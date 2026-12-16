import mongoose from 'mongoose';
import Sale from '../models/sale.model.js';
import Transaction from '../models/transactions.model.js';
import Product from '../models/products.model.js';
import Customer from '../models/customer.model.js';
import JournalEntry from '../models/journal.model.js';
import { postToLedger } from '../libs/journalHelper.js';
import { resolvePaymentAccount, resolveAccountByRole } from '../libs/paymentAccountResolver.js';
import { parsePagination, buildPaginationMeta } from '../libs/pagination.js';

const isValidObjectId = (id) => mongoose.Types.ObjectId.isValid(id);

const assertPostingAccount = (account, label) => {
  if (!account) {
    throw new Error(`${label} account is missing in Chart of Accounts!`);
  }
  if (Number(account.level) !== 4 || account.isGroup === true) {
    throw new Error(
      `${label} account "${account.code} - ${account.name}" must be a Level 4 posting account.`
    );
  }
  return account;
};

const buildSaleJournalLines = async ({
  settlementAccountId,
  revenueAccountId,
  cogsAccountId,
  inventoryAccountId,
  grandTotal,
  subTotal,
  totalCOGS,
  taxVal,
  deliveryVal,
  discountVal,
  session
}) => {
  const lines = [
    { accountId: settlementAccountId, debit: grandTotal, credit: 0 },
    { accountId: revenueAccountId, debit: 0, credit: subTotal },
    { accountId: cogsAccountId, debit: totalCOGS, credit: 0 },
    { accountId: inventoryAccountId, debit: 0, credit: totalCOGS }
  ];

  if (taxVal > 0) {
    const taxAccount = assertPostingAccount(
      await resolveAccountByRole('TAX', session),
      'Sales Tax Payable'
    );
    lines.push({ accountId: taxAccount._id, debit: 0, credit: taxVal });
  }

  if (deliveryVal > 0) {
    const deliveryAccount = assertPostingAccount(
      await resolveAccountByRole('DELIVERY', session),
      'Delivery Fees'
    );
    lines.push({ accountId: deliveryAccount._id, debit: 0, credit: deliveryVal });
  }

  if (discountVal > 0) {
    const discountAccount = assertPostingAccount(
      await resolveAccountByRole('DISCOUNT', session),
      'Sales Discounts'
    );
    lines.push({ accountId: discountAccount._id, debit: discountVal, credit: 0 });
  }

  return lines;
};

export const postCreditSaleLedgerIfMissing = async (saleDoc, session) => {
  if (!saleDoc || saleDoc.paymentMethod !== 'Credit') {
    return false;
  }

  const existingLedger = await JournalEntry.exists({
    referenceId: saleDoc._id,
    referenceType: 'CREDIT_SALE'
  }).session(session);

  if (existingLedger) {
    return false;
  }

  const stockTransactions = await Transaction.find({ saleId: saleDoc._id }).session(session);
  let totalCOGS = 0;

  for (const trans of stockTransactions) {
    const prod = await Product.findById(trans.product).session(session);
    if (prod) totalCOGS += Number(prod.costPrice || 0) * Number(trans.quantity || 0);
  }

  const receivableAccount = assertPostingAccount(
    await resolveAccountByRole('RECEIVABLE', session),
    'Accounts Receivable'
  );
  const revenueAccount = assertPostingAccount(
    await resolveAccountByRole('REVENUE', session),
    'Revenue'
  );
  const cogsAccount = assertPostingAccount(
    await resolveAccountByRole('COGS', session),
    'COGS'
  );
  const inventoryAccount = assertPostingAccount(
    await resolveAccountByRole('INVENTORY', session),
    'Inventory'
  );

  const subTotalVal = Number(saleDoc.subTotal || 0);
  const taxVal = Number(saleDoc.tax || 0);
  let deliveryVal = Number(saleDoc.deliveryCharges || 0);
  const discountVal = Number(saleDoc.discount || 0);
  const grandTotalVal = Number(saleDoc.grandTotal || 0);

  if (deliveryVal === 0) {
    const calculatedExtras = subTotalVal + taxVal - discountVal;
    if (grandTotalVal > calculatedExtras) {
      deliveryVal = Number((grandTotalVal - calculatedExtras).toFixed(2));
    }
  }

  const journalLines = await buildSaleJournalLines({
    settlementAccountId: receivableAccount._id,
    revenueAccountId: revenueAccount._id,
    cogsAccountId: cogsAccount._id,
    inventoryAccountId: inventoryAccount._id,
    grandTotal: grandTotalVal,
    subTotal: subTotalVal,
    totalCOGS,
    taxVal,
    deliveryVal,
    discountVal,
    session
  });

  await postToLedger({
    date: new Date(),
    description: `Credit Sale Approved - Invoice #${saleDoc.invoiceNumber}`,
    referenceType: 'CREDIT_SALE',
    referenceId: saleDoc._id,
    lines: journalLines
  }, session);

  return true;
};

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

    if (!items || !Array.isArray(items) || items.length === 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Items are missing!' });
    }

    if (['void', 'cancelled', 'rejected'].includes(status)) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: `Cannot create a new sale directly in '${status}' status.` });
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

    const {
      account: mappedPaymentAccount,
      paymentMethod: normalizedMethod,
      bucket: paymentBucket
    } = await resolvePaymentAccount(paymentMethod, { session });

    const receivableAccount = await resolveAccountByRole('RECEIVABLE', session);
    const isCredit = paymentBucket === 'CREDIT';

    if (isCredit) {
      assertPostingAccount(receivableAccount, 'Accounts Receivable');
    } else {
      assertPostingAccount(mappedPaymentAccount, `Payment (${normalizedMethod})`);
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
      status: currentStatus,
      createdBy: req.user?._id || null
    });

    const savedSale = await newSale.save({ session });

    let totalCOGS = 0;

    for (const item of items) {
      const qty = Number(item.quantity);
      const price = Number(item.price) || 0;

      if (!item.productId || !isValidObjectId(item.productId) || Number.isNaN(qty) || qty <= 0) {
        throw new Error('Each sale item must have a valid productId and positive quantity.');
      }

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

    if (!isCredit) {
      const revenueAccount = assertPostingAccount(
        await resolveAccountByRole('REVENUE', session),
        'Revenue'
      );
      const cogsAccount = assertPostingAccount(
        await resolveAccountByRole('COGS', session),
        'COGS'
      );
      const inventoryAccount = assertPostingAccount(
        await resolveAccountByRole('INVENTORY', session),
        'Inventory'
      );

      const journalLines = await buildSaleJournalLines({
        settlementAccountId: settlementAccount._id,
        revenueAccountId: revenueAccount._id,
        cogsAccountId: cogsAccount._id,
        inventoryAccountId: inventoryAccount._id,
        grandTotal: computedGrandTotal,
        subTotal: subTotalVal,
        totalCOGS,
        taxVal,
        deliveryVal,
        discountVal,
        session
      });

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
    const { enabled, page, limit, skip } = parsePagination(req.query);
    if (!enabled) {
      const sales = await Sale.find().sort({ createdAt: -1 });
      return res.status(200).json(sales);
    }

    const [sales, total] = await Promise.all([
      Sale.find().sort({ createdAt: -1 }).skip(skip).limit(limit),
      Sale.countDocuments()
    ]);

    return res.status(200).json({
      success: true,
      data: sales,
      pagination: buildPaginationMeta(total, page, limit)
    });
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
    const allowedStatuses = ['paid', 'pending', 'approved', 'rejected', 'hold', 'void', 'cancelled'];

    if (!isValidObjectId(id)) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Invalid Sale ID format!' });
    }

    if (!status || !allowedStatuses.includes(status)) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Invalid sale status!' });
    }

    const currentSale = await Sale.findById(id).session(session);
    if (!currentSale) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ message: 'Sale invoice nahi mili!' });
    }

    const reversalStatuses = ['rejected', 'void', 'cancelled'];
    if (reversalStatuses.includes(currentSale.status)) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: `Invoice is already ${currentSale.status} and cannot be modified.` });
    }

    if (currentSale.status === 'approved' && status === 'approved') {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ message: 'Invoice is already approved!' });
    }

    if (reversalStatuses.includes(status)) {
      const saleTxns = await Transaction.find({ saleId: currentSale._id, type: 'SALE' }).session(session);
      for (const txn of saleTxns) {
        if (txn.product && Number(txn.quantity || 0) > 0) {
          await Product.findByIdAndUpdate(
            txn.product,
            { $inc: { stock: Number(txn.quantity) } },
            { session }
          );
        }
      }

      const remainingDue = Number(currentSale.remainingAmount || 0);
      if (currentSale.customer && remainingDue > 0) {
        await Customer.findByIdAndUpdate(
          currentSale.customer,
          { $inc: { balance: -remainingDue } },
          { session }
        );
      }

      await Transaction.deleteMany({ saleId: currentSale._id }).session(session);
      await JournalEntry.deleteMany({ referenceId: currentSale._id }).session(session);

      const updatedSale = await Sale.findByIdAndUpdate(
        id,
        {
          status,
          paidAmount: 0,
          remainingAmount: 0,
          paymentStatus: 'Unpaid'
        },
        { new: true, session }
      );

      await session.commitTransaction();
      session.endSession();
      return res.status(200).json({
        message: `Sale ${status} and linked stock, balance, and ledger entries reversed.`,
        updatedSale
      });
    }

    const updatePayload = { status };
    if (status === 'approved' && req.user?._id) {
      updatePayload.approvedBy = req.user._id;
    }

    const updatedSale = await Sale.findByIdAndUpdate(
      id,
      updatePayload,
      { new: true, session }
    );

    if (status === 'approved' && updatedSale.paymentMethod === 'Credit') {
      await postCreditSaleLedgerIfMissing(updatedSale, session);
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
      status: { $nin: ['void', 'cancelled', 'rejected'] },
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

    const remainingDue = Number(sale.remainingAmount || 0);
    if (sale.customer && remainingDue > 0) {
      await Customer.findByIdAndUpdate(
        sale.customer,
        { $inc: { balance: -remainingDue } },
        { session }
      );
    }

    await Transaction.deleteMany({ saleId: sale._id }).session(session);
    await JournalEntry.deleteMany({ referenceId: sale._id }).session(session);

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