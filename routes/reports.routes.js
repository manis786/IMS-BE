import express from 'express';
import { getTrialBalance } from '../controllers/reports.controller.js';
import { getProfitAndLoss } from '../controllers/getProfitAndLoss.js';
import { authenticate } from '../middleware/auth.middleware.js';
import Account from '../models/accounts.model.js';
import JournalEntry from '../models/journal.model.js';
import { getBalanceSheet } from '../controllers/getBalanceSheet.js';

const router = express.Router();

router.use(authenticate);

const getFinanceSummaryHandler = async (req, res) => {
  try {
    const accounts = await Account.find({ isGroup: false }).lean();
    const journals = await JournalEntry.find({}).lean();

    const netByAccount = new Map();
    for (const je of journals || []) {
      for (const line of je.lines || []) {
        const key = String(line.accountId);
        const current = netByAccount.get(key) || { debit: 0, credit: 0 };
        current.debit += Number(line.debit || 0);
        current.credit += Number(line.credit || 0);
        netByAccount.set(key, current);
      }
    }

    let receivables = 0;
    let payables = 0;
    let cashBalance = 0;
    let bankBalance = 0;
    let revenue = 0;
    let expense = 0;

    for (const acc of accounts || []) {
      const idStr = String(acc._id);
      const { debit = 0, credit = 0 } = netByAccount.get(idStr) || {};
      const nameText = `${acc.name || ''} ${acc.code || ''}`.toLowerCase();

      if (acc.type === 'Asset') {
        const assetBal = debit - credit;
        if (nameText.includes('receivable') || nameText.includes('debtor')) {
          receivables += assetBal;
        } else if (nameText.includes('cash') && !nameText.includes('bank')) {
          cashBalance += assetBal;
        } else if (
          nameText.includes('bank') ||
          nameText.includes('meezan') ||
          nameText.includes('hbl') ||
          nameText.includes('ubl') ||
          nameText.includes('mcb') ||
          nameText.includes('alfalah') ||
          nameText.includes('savings') ||
          nameText.includes('current')
        ) {
          bankBalance += assetBal;
        }
      } else if (acc.type === 'Liability') {
        const liabBal = credit - debit;
        if (nameText.includes('payable') || nameText.includes('creditor')) {
          payables += liabBal;
        }
      } else if (acc.type === 'Revenue' || acc.type === 'Income') {
        revenue += credit - debit;
      } else if (acc.type === 'Expense') {
        expense += debit - credit;
      }
    }

    const netProfit = revenue - expense;

    return res.status(200).json({
      success: true,
      data: {
        stats: [
          { label: 'Receivables', value: Number(receivables.toFixed(2)) },
          { label: 'Payables', value: Number(payables.toFixed(2)) },
          { label: 'Cash Balance', value: Number(cashBalance.toFixed(2)) },
          { label: 'Bank Balance', value: Number(bankBalance.toFixed(2)) }
        ],
        profitData: [
          { name: 'Revenue', value: Number(revenue.toFixed(2)) },
          { name: 'Expense', value: Number(expense.toFixed(2)) },
          { name: 'Net Profit', value: Number(netProfit.toFixed(2)) }
        ]
      }
    });
  } catch (err) {
    console.error('getFinanceSummary error:', err);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/reports/trial-balance
router.get('/trial-balance', getTrialBalance);
router.get('/profitAndLoss', getProfitAndLoss);
router.get('/finance-summary', getFinanceSummaryHandler);

// GET /api/reports/balance-sheet
router.get('/balance-sheet', getBalanceSheet);

export default router;