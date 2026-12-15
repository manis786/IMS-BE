import mongoose from 'mongoose';
import Sale from '../models/sale.model.js';
import Transaction from '../models/transactions.model.js';
import Product from '../models/products.model.js';
import Customer from '../models/customer.model.js';
import { postToLedger } from '../libs/journalHelper.js';
import { resolvePaymentAccount, resolveAccountByRole } from '../libs/paymentAccountResolver.js';

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

export const createSale = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const {
      customerId,
      items,
      subTotal,
      discount,
      tax,
      grandTotal,
      paymentMethod = 'Cash',
      type,
      status
    } = req.body;

    let { deliveryCharges } = req.body;

    if (!items || items.length === 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Items are missing!' });
    }

    const computedGrandTotal = Number(grandTotal) || 0;
    const subTotalVal = Number(subTotal) || 0;
    const taxVal = Number(tax) || 0;
    const discountVal = Number(discount) || 0;

    let deliveryVal = Number(deliveryCharges) || 0;
    if (deliveryVal === 0) {
      const calculatedExtras = subTotalVal + taxVal - discountVal;
      if (computedGrandTotal > calculatedExtras) {
        deliveryVal = Number((computedGrandTotal - calculatedExtras).toFixed(2));
      }
    }

    // Resolve payment method & mapped COA account dynamically (no hardcoded account numbers)
    const {
      account: mappedPaymentAccount,
      paymentMethod: normalizedMethod,
      bucket: paymentBucket
    } = await resolvePaymentAccount(paymentMethod, { session });

    const receivableAccount = await resolveAccountByRole('RECEIVABLE', session);
    const isCredit = paymentBucket === 'CREDIT';

    if (isCredit && !receivableAccount) {
      throw new Error('Accounts Receivable account is missing in Chart of Accounts!');
    }

    if (!isCredit && !mappedPaymentAccount) {
      throw new Error(`Mapped COA account not found for payment method "${normalizedMethod}"!`);
    }

    const settlementAccount = isCredit ? receivableAccount : mappedPaymentAccount;

    const currentStatus = isCredit ? 'pending' : (status || 'paid');
    const remainingAmount = isCredit ? computedGrandTotal : 0;
    const paidAmount = isCredit ? 0 : computedGrandTotal;
    const paymentStatus = isCredit ? 'Unpaid' : 'Paid';
    const invoiceNumber = `INV-${Date.now()}`;

    const newSale = new Sale({
      customer: customerId && isValidObjectId(customerId) ? new mongoose.Types.ObjectId(customerId) : null,
      invoiceNumber,
      subTotal: subTotalVal,
      discount: discountVal,
      tax: taxVal,
      deliveryCharges: deliveryVal,
      grandTotal: computedGrandTotal,
      paidAmount,
      remainingAmount,
      paymentStatus,
      paymentMethod: ['Cash', 'Card', 'Mobile', 'Credit'].includes(normalizedMethod)
        ? normalizedMethod
        : paymentBucket === 'BANK'
        ? 'Mobile'
        : paymentBucket === 'CARD'
        ? 'Card'
        : paymentBucket === 'CREDIT'
        ? 'Credit'
        : 'Cash',
      type: type || 'pos',
      status: currentStatus
    });

    const savedSale = await newSale.save({ session });

    let totalCOGS = 0;

    for (const item of items) {
      const qty = Number(item.quantity) || 0;
      const price = Number(item.price) || 0;

      const productDoc = await Product.findById(item.productId).session(session);
      if (!productDoc) {
        throw new Error(`Product with ID ${item.productId} not found!`);
      }

      const itemCost = Number(productDoc.costPrice || 0);
      totalCOGS += itemCost * qty;

      await Transaction.create([{
        product: item.productId,
        type: 'SALE',
        quantity: qty,
        price: price,
        totalAmount: Number(item.total || qty * price),
        paymentMethod: normalizedMethod,
        paymentBucket,
        accountId: settlementAccount._id,
        saleId: savedSale._id,
        customer: customerId && isValidObjectId(customerId) ? customerId : null,
        refId: invoiceNumber,
        notes: `POS ${normalizedMethod} Sale (${settlementAccount.name}) - ${productDoc.name}`
      }], { session });

      await Product.findByIdAndUpdate(item.productId, {
        $inc: { stock: -qty }
      }, { session });
    }

    if (isCredit && customerId && isValidObjectId(customerId)) {
      await Customer.findByIdAndUpdate(customerId, {
        $inc: { balance: computedGrandTotal }
      }, { session });
    }

    // Immediate double-entry posting for non-credit sales into the mapped payment account
    if (!isCredit) {
      const revenueAccount = await resolveAccountByRole('REVENUE', session);
      const cogsAccount = await resolveAccountByRole('COGS', session);
      const inventoryAccount = await resolveAccountByRole('INVENTORY', session);

      if (!revenueAccount || !cogsAccount || !inventoryAccount) {
        throw new Error('Essential accounting accounts (Revenue, COGS, Inventory) are missing in Chart of Accounts!');
      }

      const journalLines = [
        { accountId: settlementAccount._id, debit: computedGrandTotal, credit: 0 },
        { accountId: revenueAccount._id, debit: 0, credit: subTotalVal },
        { accountId: cogsAccount._id, debit: totalCOGS, credit: 0 },
        { accountId: inventoryAccount._id, debit: 0, credit: totalCOGS }
      ];

      if (taxVal > 0) {
        const taxAccount = await resolveAccountByRole('TAX', session);
        if (taxAccount) {
          journalLines.push({ accountId: taxAccount._id, debit: 0, credit: taxVal });
        }
      }

      if (deliveryVal > 0) {
        const deliveryAccount = await resolveAccountByRole('DELIVERY', session);
        if (deliveryAccount) {
          journalLines.push({ accountId: deliveryAccount._id, debit: 0, credit: deliveryVal });
        }
      }

      if (discountVal > 0) {
        const discountAccount = await resolveAccountByRole('DISCOUNT', session);
        if (discountAccount) {
          journalLines.push({ accountId: discountAccount._id, debit: discountVal, credit: 0 });
        }
      }

      await postToLedger({
        date: new Date(),
        description: `POS ${normalizedMethod} Sale (${settlementAccount.name}) - Invoice #${savedSale.invoiceNumber}`,
        referenceType: 'POS_SALE',
        referenceId: savedSale._id,
        lines: journalLines
      }, session);
    }

    await session.commitTransaction();
    session.endSession();

    return res.status(201).json({
      message: 'Sale successful',
      invoiceId: savedSale._id,
      invoiceNumber: savedSale.invoiceNumber,
      paymentMethod: normalizedMethod,
      paymentBucket,
      mappedAccount: {
        id: settlementAccount._id,
        code: settlementAccount.code,
        name: settlementAccount.name
      }
    });
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    console.error('Sale Error Detail:', err);
    return res.status(500).json({ error: 'Sale failed: ' + err.message });
  }
};

export const getAllSales = async (req, res) => {
  try {
    const sales = await Sale.find().sort({ createdAt: -1 });
    return res.status(200).json(sales);
  } catch (err) {
    return res.status(500).json({ error: 'Errors While Fetching Sales Data' });
  }
};

export const updateSaleStatus = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { id } = req.params;
    const { status } = req.body;

    const currentSale = await Sale.findById(id).session(session);
    if (!currentSale) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ message: 'Sale invoice nahi mili!' });
    }

    if (currentSale.status === 'approved' && status === 'approved') {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Invoice is already approved!' });
    }

    const updatedSale = await Sale.findByIdAndUpdate(
      id,
      { status },
      { new: true, session }
    );

    if (status === 'approved' && updatedSale.paymentMethod === 'Credit') {
      const stockTransactions = await Transaction.find({ saleId: updatedSale._id }).session(session);
      let totalCOGS = 0;

      for (const trans of stockTransactions) {
        const prod = await Product.findById(trans.product).session(session);
        if (prod) totalCOGS += Number(prod.costPrice || 0) * Number(trans.quantity || 0);
      }

      const receivableAccount = await resolveAccountByRole('RECEIVABLE', session);
      const revenueAccount = await resolveAccountByRole('REVENUE', session);
      const cogsAccount = await resolveAccountByRole('COGS', session);
      const inventoryAccount = await resolveAccountByRole('INVENTORY', session);

      if (!receivableAccount || !revenueAccount || !cogsAccount || !inventoryAccount) {
        throw new Error('Essential accounting accounts (Receivable, Revenue, COGS, Inventory) are missing in Chart of Accounts!');
      }

      const subTotalVal = Number(updatedSale.subTotal || 0);
      const taxVal = Number(updatedSale.tax || 0);
      let deliveryVal = Number(updatedSale.deliveryCharges || 0);
      const discountVal = Number(updatedSale.discount || 0);
      const grandTotalVal = Number(updatedSale.grandTotal || 0);

      if (deliveryVal === 0) {
        const calculatedExtras = subTotalVal + taxVal - discountVal;
        if (grandTotalVal > calculatedExtras) {
          deliveryVal = Number((grandTotalVal - calculatedExtras).toFixed(2));
        }
      }

      const journalLines = [
        { accountId: receivableAccount._id, debit: grandTotalVal, credit: 0 },
        { accountId: revenueAccount._id, debit: 0, credit: subTotalVal },
        { accountId: cogsAccount._id, debit: totalCOGS, credit: 0 },
        { accountId: inventoryAccount._id, debit: 0, credit: totalCOGS }
      ];

      if (taxVal > 0) {
        const taxAccount = await resolveAccountByRole('TAX', session);
        if (taxAccount) {
          journalLines.push({ accountId: taxAccount._id, debit: 0, credit: taxVal });
        }
      }

      if (deliveryVal > 0) {
        const deliveryAccount = await resolveAccountByRole('DELIVERY', session);
        if (deliveryAccount) {
          journalLines.push({ accountId: deliveryAccount._id, debit: 0, credit: deliveryVal });
        }
      }

      if (discountVal > 0) {
        const discountAccount = await resolveAccountByRole('DISCOUNT', session);
        if (discountAccount) {
          journalLines.push({ accountId: discountAccount._id, debit: discountVal, credit: 0 });
        }
      }

      await postToLedger({
        date: new Date(),
        description: `Credit Sale Approved - Invoice #${updatedSale.invoiceNumber}`,
        referenceType: 'CREDIT_SALE',
        referenceId: updatedSale._id,
        lines: journalLines
      }, session);
    }

    await session.commitTransaction();
    session.endSession();

    return res.status(200).json({ message: 'Sale status updated successfully', updatedSale });
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    console.error('Update Status Error:', err);
    return res.status(500).json({ error: 'Update failed: ' + err.message });
  }
};

export const getUnpaidSalesByCustomer = async (req, res) => {
  try {
    const { customerId } = req.params;

    if (!isValidObjectId(customerId)) {
      return res.status(400).json({ message: 'Invalid Customer ID format!' });
    }

    const unpaidSales = await Sale.find({
      customer: customerId,
      $or: [
        { status: 'pending' },
        { remainingAmount: { $gt: 0 } }
      ]
    }).sort({ createdAt: 1 });

    return res.status(200).json(unpaidSales);
  } catch (err) {
    console.error('Fetch Unpaid Sales Error:', err);
    return res.status(500).json({ error: 'Failed to fetch unpaid invoices: ' + err.message });
  }
};
export const deleteSale = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Invalid Sale ID format!' });
    }

    const sale = await Sale.findById(id).session(session);
    if (!sale) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ message: 'Sale invoice nahi mili!' });
    }

    // 1. Restore product stock from SALE transactions
    const saleTxns = await Transaction.find({ saleId: sale._id, type: 'SALE' }).session(session);
    for (const txn of saleTxns) {
      if (txn.product && Number(txn.quantity || 0) > 0) {
        await Product.findByIdAndUpdate(
          txn.product,
          { $inc: { stock: Number(txn.quantity) } },
          { session }
        );
      }
    }

    // 2. Revert unpaid customer credit balance if applicable
    const remainingDue = Number(sale.remainingAmount || 0);
    if (sale.customer && remainingDue > 0) {
      await Customer.findByIdAndUpdate(
        sale.customer,
        { $inc: { balance: -remainingDue } },
        { session }
      );
    }

    // 3. Delete linked Transactions & JournalEntries
    await Transaction.deleteMany({ saleId: sale._id }).session(session);
    await JournalEntry.deleteMany({ referenceId: sale._id }).session(session);

    // 4. Delete Sale record
    await Sale.findByIdAndDelete(sale._id).session(session);

    await session.commitTransaction();
    session.endSession();

    return res.status(200).json({
      success: true,
      message: 'Sale and linked stock, transactions, and journal entries deleted successfully.'
    });
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    console.error('Delete Sale Error:', err);
    return res.status(500).json({ error: 'Delete failed: ' + err.message });
  }
};
