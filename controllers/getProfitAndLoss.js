import JournalEntry from '../models/journal.model.js';
import Account from '../models/accounts.model.js';

const buildDateFilter = (fromDate, toDate) => {
  const filter = {};
  if (fromDate || toDate) {
    filter.date = {};
    if (fromDate) {
      filter.date.$gte = new Date(`${fromDate}T00:00:00.000Z`);
    }
    if (toDate) {
      filter.date.$lte = new Date(`${toDate}T23:59:59.999Z`);
    }
  }
  return filter;
};

export const getProfitAndLoss = async (req, res) => {
  try {
    const { fromDate, toDate, hideZero } = req.query;
    const shouldHideZero = hideZero === 'true' || hideZero === true;

    const dateMatch = buildDateFilter(fromDate, toDate);

    // Aggregate debit & credit per account from posted/journal lines
    const movementAgg = await JournalEntry.aggregate([
      { $match: dateMatch },
      { $unwind: '$lines' },
      {
        $group: {
          _id: '$lines.accountId',
          totalDebit: { $sum: { $ifNull: ['$lines.debit', 0] } },
          totalCredit: { $sum: { $ifNull: ['$lines.credit', 0] } }
        }
      }
    ]);

    const movementMap = new Map();
    for (const item of movementAgg) {
      if (item._id) {
        movementMap.set(String(item._id), {
          debit: Number(item.totalDebit || 0),
          credit: Number(item.totalCredit || 0)
        });
      }
    }

    // Fetch posting Revenue & Expense accounts ordered by code (exclude group headers)
    const accounts = await Account.find({
      type: { $in: ['Revenue', 'Income', 'Expense'] },
      isGroup: false
    })
      .sort({ code: 1 })
      .lean();

    const revenueRows = [];
    const cogsRows = [];
    const opexRows = [];

    let revenueTotal = 0;
    let cogsTotal = 0;
    let opexTotal = 0;

    for (const acc of accounts) {
      const accId = String(acc._id);
      const code = String(acc.code || '');
      const move = movementMap.get(accId) || { debit: 0, credit: 0 };

      const isRevenue =
        acc.type === 'Revenue' ||
        acc.type === 'Income' ||
        code.startsWith('4');

      if (isRevenue) {
        // Revenue has Credit normal balance
        const amount = move.credit - move.debit;
        if (shouldHideZero && amount === 0) continue;

        revenueRows.push({
          _id: acc._id,
          code: acc.code,
          name: acc.name,
          amount,
          rowType: acc.rowType || 'ACCOUNT',
          depth: acc.depth ?? 0
        });
        revenueTotal += amount;
      } else {
        // Expense accounts have Debit normal balance
        // 5100 hierarchy = COGS, remaining expense accounts = Operating Expenses
        const amount = move.debit - move.credit;
        if (shouldHideZero && amount === 0) continue;

        const isCogs = code.startsWith('51');
        const rowItem = {
          _id: acc._id,
          code: acc.code,
          name: acc.name,
          amount,
          rowType: acc.rowType || 'ACCOUNT',
          depth: acc.depth ?? 0
        };

        if (isCogs) {
          cogsRows.push(rowItem);
          cogsTotal += amount;
        } else {
          opexRows.push(rowItem);
          opexTotal += amount;
        }
      }
    }

    const grossProfit = revenueTotal - cogsTotal;
    const netProfit = grossProfit - opexTotal;

    return res.status(200).json({
      success: true,
      data: {
        revenue: {
          rows: revenueRows,
          total: revenueTotal
        },
        cogs: {
          rows: cogsRows,
          total: cogsTotal
        },
        grossProfit,
        operatingExpenses: {
          rows: opexRows,
          total: opexTotal
        },
        netProfit
      }
    });
  } catch (error) {
    console.error('getProfitAndLoss error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to generate Profit & Loss report.'
    });
  }
};

export default getProfitAndLoss;
