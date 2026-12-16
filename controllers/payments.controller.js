import mongoose from 'mongoose';
import Transaction from '../models/transactions.model.js';
import Sale from '../models/sale.model.js';
import Purchase from '../models/purchases.model.js';
import Customer from '../models/customer.model.js';
import Supplier from '../models/suppliers.model.js';
import { postToLedger } from '../libs/journalHelper.js';
import { resolvePaymentAccount, resolveAccountByRole } from '../libs/paymentAccountResolver.js';
import { postCreditSaleLedgerIfMissing } from './sales.controller.js';

export const receiveCustomerPayment = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { customerId, amountPaid, paymentMethod, referenceNo } = req.body;

    if (!customerId || !mongoose.Types.ObjectId.isValid(customerId) || !amountPaid || !paymentMethod) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: 'Valid customer ID, amount paid, and payment method are required.'
      });
    }

    const paidAmountVal = Number(amountPaid);
    if (Number.isNaN(paidAmountVal) || paidAmountVal <= 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: 'Valid positive amountPaid is required.'
      });
    }

    const {
      account: collectionAccount,
      paymentMethod: normalizedMethod,
      bucket: paymentBucket
    } = await resolvePaymentAccount(paymentMethod, { session });

    const receivableAccount = await resolveAccountByRole('RECEIVABLE', session);

    if (!collectionAccount || !receivableAccount) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: 'Accounting Error: Mapped payment account or Accounts Receivable account is missing in Chart of Accounts!'
      });
    }

    if (Number(collectionAccount.level) !== 4 || collectionAccount.isGroup === true) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: `Payment account "${collectionAccount.code} - ${collectionAccount.name}" must be a Level 4 posting account.`
      });
    }

    if (Number(receivableAccount.level) !== 4 || receivableAccount.isGroup === true) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: `Receivable account "${receivableAccount.code} - ${receivableAccount.name}" must be a Level 4 posting account.`
      });
    }

    const unpaidInvoices = await Sale.find({
      customer: customerId,
      status: { $nin: ['void', 'cancelled', 'rejected'] },
      $or: [
        { paymentStatus: { $ne: 'Paid' } },
        { remainingAmount: { $gt: 0 } },
        { status: 'pending' }
      ]
    }).sort({ createdAt: 1 }).session(session);

    let remainingPayment = paidAmountVal;
    const allocations = [];

    for (const invoice of unpaidInvoices) {
      if (remainingPayment <= 0) break;

      const invoiceTotal = Number(invoice.grandTotal ?? invoice.totalAmount ?? 0);
      const alreadyPaid = Number(invoice.paidAmount ?? 0);
      const dueAmount = Math.max(0, invoiceTotal - alreadyPaid);

      if (dueAmount <= 0) continue;

      if (invoice.paymentMethod === 'Credit') {
        await postCreditSaleLedgerIfMissing(invoice, session);
      }

      if (remainingPayment >= dueAmount) {
        remainingPayment -= dueAmount;
        invoice.paidAmount = invoiceTotal;
        invoice.paymentStatus = 'Paid';
        invoice.remainingAmount = 0;
        invoice.status = 'paid';
      } else {
        invoice.paidAmount = alreadyPaid + remainingPayment;
        invoice.paymentStatus = 'Partial';
        invoice.remainingAmount = Math.max(0, invoiceTotal - invoice.paidAmount);
        if (invoice.status === 'pending') {
          invoice.status = 'approved';
        }
        remainingPayment = 0;
      }

      await invoice.save({ session });
      allocations.push({
        invoiceId: invoice._id,
        allocatedAmount: invoice.paidAmount,
        remainingAmount: invoice.remainingAmount
      });
    }

    await Customer.findByIdAndUpdate(customerId, {
      $inc: { balance: -paidAmountVal }
    }, { session });

    const advanceAmount = remainingPayment > 0 ? remainingPayment : 0;

    const paymentTransaction = await Transaction.create([{
      type: 'RECEIVE_PAYMENT',
      customer: customerId,
      totalAmount: paidAmountVal,
      paymentMethod: normalizedMethod,
      paymentBucket,
      accountId: collectionAccount._id,
      refId: referenceNo || null,
      notes: `Payment received via ${normalizedMethod} (${collectionAccount.name}): ${paidAmountVal} (Allocated: ${paidAmountVal - advanceAmount}, Advance: ${advanceAmount})`
    }], { session });

    await postToLedger({
      date: new Date(),
      description: `Customer Payment Received (${normalizedMethod} - ${collectionAccount.name}) - Ref: ${referenceNo || 'N/A'}`,
      referenceType: 'RECEIVE_PAYMENT',
      referenceId: paymentTransaction[0]._id,
      lines: [
        { accountId: collectionAccount._id, debit: paidAmountVal, credit: 0 },
        { accountId: receivableAccount._id, debit: 0, credit: paidAmountVal }
      ]
    }, session);

    await session.commitTransaction();
    session.endSession();

    return res.status(200).json({
      success: true,
      message: 'Customer payment received, allocated, and posted to ledger successfully.',
      data: {
        paymentTransaction: paymentTransaction[0],
        allocations,
        advanceCredit: advanceAmount
      }
    });
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    console.error('Payment Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const paySupplierBill = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { supplierId, amountPaid, paymentMethod, referenceNo } = req.body;

    if (!supplierId || !mongoose.Types.ObjectId.isValid(supplierId) || !amountPaid || !paymentMethod) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: 'Valid supplier ID, amount paid, and payment method are required.'
      });
    }

    const paidAmountVal = Number(amountPaid);
    if (Number.isNaN(paidAmountVal) || paidAmountVal <= 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: 'Valid positive amountPaid is required.'
      });
    }

    const {
      account: payoutAccount,
      paymentMethod: normalizedMethod,
      bucket: paymentBucket
    } = await resolvePaymentAccount(paymentMethod, { session });

    const payableAccount = await resolveAccountByRole('PAYABLE', session);

    if (!payoutAccount || !payableAccount) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: 'Accounting Error: Mapped payment account or Accounts Payable account is missing in Chart of Accounts!'
      });
    }

    if (Number(payoutAccount.level) !== 4 || payoutAccount.isGroup === true) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: `Payment account "${payoutAccount.code} - ${payoutAccount.name}" must be a Level 4 posting account.`
      });
    }

    if (Number(payableAccount.level) !== 4 || payableAccount.isGroup === true) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: `Payable account "${payableAccount.code} - ${payableAccount.name}" must be a Level 4 posting account.`
      });
    }

    const unpaidBills = await Purchase.find({
      supplier: supplierId,
      status: { $in: ['Approved', 'Received'] },
      paymentStatus: { $ne: 'Paid' }
    }).sort({ createdAt: 1 }).session(session);

    let remainingPayment = paidAmountVal;
    const allocations = [];

    for (const bill of unpaidBills) {
      if (remainingPayment <= 0) break;

      const billTotal = Number(bill.totalAmount || 0);
      const alreadyPaid = Number(bill.paidAmount || 0);
      const dueAmount = Math.max(0, billTotal - alreadyPaid);

      if (dueAmount <= 0) continue;

      if (remainingPayment >= dueAmount) {
        remainingPayment -= dueAmount;
        bill.paidAmount = billTotal;
        bill.paymentStatus = 'Paid';
      } else {
        bill.paidAmount = alreadyPaid + remainingPayment;
        bill.paymentStatus = 'Partial';
        remainingPayment = 0;
      }

      await bill.save({ session });
      allocations.push({
        billId: bill._id,
        allocatedAmount: bill.paidAmount,
        remainingAmount: Math.max(0, billTotal - bill.paidAmount)
      });
    }

    await Supplier.findByIdAndUpdate(
      supplierId,
      { $inc: { balance: -paidAmountVal } },
      { session }
    );

    const advanceAmount = remainingPayment > 0 ? remainingPayment : 0;

    const paymentTransaction = await Transaction.create([{
      type: 'PAY_SUPPLIER',
      supplier: supplierId,
      totalAmount: paidAmountVal,
      paymentMethod: normalizedMethod,
      paymentBucket,
      accountId: payoutAccount._id,
      refId: referenceNo || null,
      notes: `Supplier payment via ${normalizedMethod} (${payoutAccount.name}): ${paidAmountVal} (Allocated: ${paidAmountVal - advanceAmount}, Advance: ${advanceAmount})`
    }], { session });

    await postToLedger({
      date: new Date(),
      description: `Supplier Payment Paid (${normalizedMethod} - ${payoutAccount.name}) - Ref: ${referenceNo || 'N/A'}`,
      referenceType: 'SUPPLIER_PAYMENT',
      referenceId: paymentTransaction[0]._id,
      lines: [
        { accountId: payableAccount._id, debit: paidAmountVal, credit: 0 },
        { accountId: payoutAccount._id, debit: 0, credit: paidAmountVal }
      ]
    }, session);

    await session.commitTransaction();
    session.endSession();

    return res.status(200).json({
      success: true,
      message: 'Supplier payment processed and posted to ledger successfully.',
      data: {
        paymentTransaction: paymentTransaction[0],
        allocations,
        advanceCredit: advanceAmount
      }
    });
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    console.error('Supplier Payment Error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};