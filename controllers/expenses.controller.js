import mongoose from 'mongoose';
import Expense from '../models/expenses.model.js';
import Account from '../models/accounts.model.js';
import Transaction from '../models/transactions.model.js';
import { postToLedger } from '../libs/journalHelper.js';
import { resolvePaymentAccount } from '../libs/paymentAccountResolver.js';
import JournalEntry from '../models/journal.model.js';

const escapeRegex = (str) => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const getAllExpenses = async (req, res) => {
  try {
    const expenses = await Expense.find().sort({ createdAt: -1 });
    return res.status(200).json({ success: true, data: expenses });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const createExpense = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { title, category, amount, date, paymentMethod, status, branch, description } = req.body;

    if (!title || !category || amount === undefined || amount === null) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: 'Title, category, and amount are required.' });
    }

    const numAmount = Number(amount);
    if (Number.isNaN(numAmount) || numAmount < 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: 'Valid positive amount is required.' });
    }

    const {
      account: paymentAccount,
      paymentMethod: normalizedMethod,
      bucket: paymentBucket
    } = await resolvePaymentAccount(paymentMethod || 'Cash', { session });

    const newExpense = new Expense({
      title,
      category,
      amount: numAmount,
      date: date || new Date().toISOString().split('T')[0],
      paymentMethod: normalizedMethod,
      status: status || 'Paid',
      branch: branch || 'Karachi HQ',
      description: description || ''
    });

    const savedExpense = await newExpense.save({ session });

    if (savedExpense.status === 'Paid') {
      const expenseAccount = await Account.findOne({
        $or: [
          { name: { $regex: new RegExp(escapeRegex(category), 'i') }, isGroup: false },
          { type: 'Expense', isGroup: false }
        ]
      }).session(session);

      if (!paymentAccount || !expenseAccount) {
        throw new Error('Mapped payment account or Expense account is missing in Chart of Accounts!');
      }

      await Transaction.create([{
        type: 'EXPENSE',
        totalAmount: numAmount,
        paymentMethod: normalizedMethod,
        paymentBucket,
        accountId: paymentAccount._id,
        refId: `EXP-${String(savedExpense._id).slice(-6)}`,
        notes: `${savedExpense.title} (${savedExpense.category}) via ${normalizedMethod}`
      }], { session });

      await postToLedger({
        date: new Date(savedExpense.date),
        description: `Expense: ${savedExpense.title} (${savedExpense.category}) via ${normalizedMethod}`,
        referenceType: 'EXPENSE',
        referenceId: savedExpense._id,
        lines: [
          { accountId: expenseAccount._id, debit: numAmount, credit: 0 },
          { accountId: paymentAccount._id, debit: 0, credit: numAmount }
        ]
      }, session);
    }

    await session.commitTransaction();
    session.endSession();

    return res.status(201).json({
      success: true,
      message: 'Expense recorded successfully!',
      data: savedExpense
    });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error('Create Expense Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const deleteExpense = async (req, res) => {
  try {
    const { id } = req.params;
    const deleted = await Expense.findByIdAndDelete(id);

    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Expense not found' });
    }

    return res.status(200).json({ success: true, message: 'Expense deleted successfully' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
