import mongoose from 'mongoose';
import Voucher from '../models/voucher.model.js';
import JournalEntry from '../models/journal.model.js';
import Account from '../models/accounts.model.js';
import Transaction from '../models/transactions.model.js';
import Expense from '../models/expenses.model.js';

const escapeRegex = (str) => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const inferBucketFromAccount = (acc) => {
  const name = String(acc?.name || '').toLowerCase();
  if (name.includes('cash')) return { paymentMethod: 'Cash', bucket: 'CASH' };
  if (name.includes('card') || name.includes('pos')) return { paymentMethod: 'Card', bucket: 'CARD' };
  if (
    name.includes('bank') ||
    name.includes('wallet') ||
    name.includes('easypaisa') ||
    name.includes('jazzcash') ||
    name.includes('savings')
  ) {
    return { paymentMethod: 'Bank', bucket: 'BANK' };
  }
  if (name.includes('receivable')) return { paymentMethod: 'Credit', bucket: 'CREDIT' };
  return null;
};

const mapToExpensePaymentMethod = (voucherType, items = []) => {
  const vt = String(voucherType || '').toLowerCase();
  if (vt.includes('bank')) return 'Bank Transfer';
  if (vt.includes('cash')) return 'Cash';

  const combinedText = items.map((i) => String(i.narration || '')).join(' ').toLowerCase();
  if (combinedText.includes('cheque') || combinedText.includes('check')) return 'Cheque';
  if (combinedText.includes('card')) return 'Credit Card';
  if (combinedText.includes('bank')) return 'Bank Transfer';
  return 'Cash';
};

const formatExpenseDate = (rawDate) => {
  const d = rawDate ? new Date(rawDate) : new Date();
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().split('T')[0];
  }
  return d.toISOString().split('T')[0];
};

export const getNextVoucherNumber = async (req, res) => {
  try {
    const { type } = req.params;

    const prefixes = {
      'Cash Payment': 'CP',
      'Cash Receipt': 'CR',
      'Bank Payment': 'BP',
      'Bank Receipt': 'BR',
      Journal: 'JV'
    };

    const prefix = prefixes[type] || 'VO';
    const year = new Date().getFullYear();
    const regexPattern = new RegExp(`^${prefix}-${year}-\\d+$`);

    const lastVoucher = await Voucher.findOne({
      voucherType: type,
      voucherNumber: { $regex: regexPattern }
    }).sort({ createdAt: -1 });

    let nextSeq = 1;

    if (lastVoucher && lastVoucher.voucherNumber) {
      const parts = lastVoucher.voucherNumber.split('-');
      const lastNum = parseInt(parts[2], 10);
      if (!Number.isNaN(lastNum)) {
        nextSeq = lastNum + 1;
      }
    }

    const paddedSeq = String(nextSeq).padStart(3, '0');
    const nextVoucherNumber = `${prefix}-${year}-${paddedSeq}`;

    return res.status(200).json({ success: true, voucherNumber: nextVoucherNumber });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
};

export const createVoucher = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { voucherType, voucherNumber, date, items, narration, branch } = req.body;

    if (!items || items.length === 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: 'Voucher must have at least one line item.' });
    }

    let totalDebit = 0;
    let totalCredit = 0;
    const accountDocsMap = new Map();

    for (const item of items) {
      if (!item.account || !mongoose.Types.ObjectId.isValid(item.account)) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({ success: false, message: 'Each voucher item must reference a valid account.' });
      }
      const d = Number(item.debit) || 0;
      const c = Number(item.credit) || 0;
      if (d < 0 || c < 0) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({ success: false, message: 'Voucher debit and credit amounts cannot be negative.' });
      }

      const accDoc = await Account.findById(item.account).session(session).lean();
      if (!accDoc) {
        await session.abortTransaction();
        session.endSession();
        return res.status(404).json({ success: false, message: 'Referenced account not found in Chart of Accounts.' });
      }
      if (Number(accDoc.level) !== 4 || accDoc.isGroup === true) {
        await session.abortTransaction();
        session.endSession();
        return res.status(400).json({
          success: false,
          message: `Posting restricted to Level 4 accounts only. "${accDoc.code} - ${accDoc.name}" is Level ${accDoc.level}.`
        });
      }

      accountDocsMap.set(String(accDoc._id), accDoc);
      totalDebit += d;
      totalCredit += c;
    }

    if (Math.abs(totalDebit - totalCredit) > 0.01) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({
        success: false,
        message: `Debit and Credit must be equal. Total Debit: ${totalDebit}, Total Credit: ${totalCredit}`
      });
    }

    const newVoucher = new Voucher({
      voucherType,
      voucherNumber,
      date: date || Date.now(),
      items,
      totalAmount: totalDebit,
      createdBy: req.user?._id || null
    });

    const savedVoucher = await newVoucher.save({ session });

    const journalLines = items.map((item) => ({
      accountId: item.account,
      debit: Number(item.debit) || 0,
      credit: Number(item.credit) || 0
    }));

    const journalEntry = new JournalEntry({
      date: savedVoucher.date,
      description: narration || `${savedVoucher.voucherType} - ${savedVoucher.voucherNumber}`,
      referenceType: 'VOUCHER',
      referenceId: savedVoucher._id,
      lines: journalLines
    });

    await journalEntry.save({ session });

    const expensePaymentMethod = mapToExpensePaymentMethod(savedVoucher.voucherType, items);
    const expenseDateStr = formatExpenseDate(savedVoucher.date);
    const expenseDocsToInsert = [];

    for (const item of items) {
      const debitVal = Number(item.debit) || 0;
      const creditVal = Number(item.credit) || 0;
      const netMovement = debitVal - creditVal;
      if (netMovement === 0) continue;

      const accDoc = accountDocsMap.get(String(item.account));
      if (!accDoc) continue;

      const inferred = inferBucketFromAccount(accDoc);
      if (inferred) {
        await Transaction.create([{
          type: 'VOUCHER',
          totalAmount: Math.abs(netMovement),
          paymentMethod: inferred.paymentMethod,
          paymentBucket: inferred.bucket,
          direction: netMovement >= 0 ? 'IN' : 'OUT',
          accountId: accDoc._id,
          refId: savedVoucher.voucherNumber,
          notes: item.narration || narration || `${savedVoucher.voucherType} (${accDoc.name})`
        }], { session });
      }

      if (String(accDoc.type || '').trim() === 'Expense' && netMovement > 0) {
        const lineTitle =
          String(item.narration || '').trim() ||
          String(narration || '').trim() ||
          `${accDoc.name} (${savedVoucher.voucherNumber})`;

        expenseDocsToInsert.push({
          title: lineTitle,
          category: accDoc.name || 'General Expense',
          amount: netMovement,
          date: expenseDateStr,
          paymentMethod: expensePaymentMethod,
          status: 'Paid',
          branch: branch || 'Karachi HQ',
          description: `Auto-synced from Voucher ${savedVoucher.voucherNumber} [VOUCHER:${savedVoucher.voucherNumber}]`
        });
      }
    }

    if (expenseDocsToInsert.length > 0) {
      await Expense.insertMany(expenseDocsToInsert, { session });
    }

    await session.commitTransaction();
    session.endSession();

    return res.status(201).json({
      success: true,
      message: 'Voucher created and posted to journals successfully',
      data: savedVoucher
    });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    return res.status(500).json({ success: false, error: error.message });
  }
};

export const deleteVoucher = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: 'Invalid Voucher ID format.' });
    }

    const voucher = await Voucher.findById(id).session(session);
    if (!voucher) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ success: false, message: 'Voucher not found.' });
    }

    await JournalEntry.deleteMany({ referenceId: voucher._id }).session(session);

    await Transaction.deleteMany({
      type: 'VOUCHER',
      refId: voucher.voucherNumber
    }).session(session);

    if (voucher.voucherNumber) {
      await Expense.deleteMany({
        description: { $regex: `\\[VOUCHER:${escapeRegex(voucher.voucherNumber)}\\]` }
      }).session(session);
    }

    await Voucher.findByIdAndDelete(voucher._id).session(session);

    await session.commitTransaction();
    session.endSession();

    return res.status(200).json({
      success: true,
      message: 'Voucher and linked ledger/transaction/expense entries deleted successfully.'
    });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    return res.status(500).json({ success: false, error: error.message });
  }
};