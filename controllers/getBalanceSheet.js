import mongoose from 'mongoose';
import Account from '../models/accounts.model.js';
import JournalEntry from '../models/journal.model.js';

const buildAsOfFilter = (asOfDate, toDate) => {
  const targetDate = asOfDate || toDate;
  if (!targetDate) return {};
  return {
    date: { $lte: new Date(`${targetDate}T23:59:59.999Z`) }
  };
};

export const getBalanceSheet = async (req, res) => {
  try {
    const hideZero = req.query.hideZero === 'true' || req.query.hideZero === true;
    const { asOfDate, toDate } = req.query;
    const dateMatch = buildAsOfFilter(asOfDate, toDate);

    const accounts = await Account.find({}).sort({ code: 1 }).lean();
    if (!accounts || accounts.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          asOfDate: asOfDate || toDate || new Date().toISOString().slice(0, 10),
          assets: { rows: [], total: 0 },
          liabilities: { rows: [], total: 0 },
          equity: { rows: [], total: 0 },
          netProfit: 0,
          totalLiabilitiesAndEquity: 0,
          difference: 0,
          isBalanced: true
        }
      });
    }

    const pipeline = [];
    if (Object.keys(dateMatch).length > 0) {
      pipeline.push({ $match: dateMatch });
    }
    pipeline.push(
      { $unwind: '$lines' },
      {
        $group: {
          _id: '$lines.accountId',
          totalDebit: { $sum: { $ifNull: ['$lines.debit', 0] } },
          totalCredit: { $sum: { $ifNull: ['$lines.credit', 0] } }
        }
      }
    );

    const movementAgg = await JournalEntry.aggregate(pipeline);
    const movementMap = new Map();
    for (const m of movementAgg) {
      if (m._id) {
        movementMap.set(String(m._id), {
          debit: Number(m.totalDebit || 0),
          credit: Number(m.totalCredit || 0)
        });
      }
    }

    // Net Profit / Loss up to asOfDate so Balance Sheet stays in balance
    let totalRevenue = 0;
    let totalExpense = 0;

    const accountMap = {};
    for (const acc of accounts) {
      const idStr = String(acc._id);
      const move = movementMap.get(idStr) || { debit: 0, credit: 0 };
      const parentIdStr =
        acc.parent || acc.parentId ? String(acc.parent || acc.parentId) : null;

      if (!acc.isGroup) {
        if (acc.type === 'Revenue' || acc.type === 'Income') {
          totalRevenue += move.credit - move.debit;
        } else if (acc.type === 'Expense') {
          totalExpense += move.debit - move.credit;
        }
      }

      let signedBalance = 0;
      if (acc.type === 'Asset') {
        signedBalance = move.debit - move.credit;
      } else if (acc.type === 'Liability' || acc.type === 'Equity') {
        signedBalance = move.credit - move.debit;
      }

      accountMap[idStr] = {
        _id: idStr,
        code: acc.code || '',
        name: acc.name || '',
        type: acc.type || '',
        level: Number(acc.level || 1),
        isGroup: Boolean(acc.isGroup),
        parentId: parentIdStr,
        ownBalance: signedBalance,
        balance: signedBalance,
        children: []
      };
    }

    const buildSectionTree = (sectionType) => {
      const sectionNodes = Object.values(accountMap).filter((n) => n.type === sectionType);
      const sectionMap = {};
      sectionNodes.forEach((n) => {
        sectionMap[n._id] = { ...n, children: [] };
      });

      const roots = [];
      sectionNodes.forEach((n) => {
        const node = sectionMap[n._id];
        if (n.parentId && sectionMap[n.parentId]) {
          sectionMap[n.parentId].children.push(node);
        } else {
          roots.push(node);
        }
      });

      const rollup = (node) => {
        let sum = Number(node.ownBalance || 0);
        if (node.children && node.children.length > 0) {
          for (const child of node.children) {
            sum += rollup(child);
          }
        }
        node.balance = Number(sum.toFixed(2));
        return node.balance;
      };

      let sectionTotal = 0;
      roots.forEach((r) => {
        sectionTotal += rollup(r);
      });

      const flatten = (nodes, depth = 0) => {
        let rows = [];
        for (const node of nodes) {
          const hasChildren = node.children && node.children.length > 0;
          if (hideZero && Math.abs(Number(node.balance || 0)) < 0.005) continue;

          rows.push({
            _id: node._id,
            parentId: node.parentId,
            code: node.code,
            name: node.name,
            amount: hasChildren ? null : node.balance,
            depth,
            level: node.level,
            isGroup: node.isGroup,
            hasChildren,
            rowType: hasChildren ? 'HEADER' : 'ACCOUNT'
          });

          if (hasChildren) {
            rows = rows.concat(flatten(node.children, depth + 1));
            rows.push({
              _id: `subtotal-${node._id}`,
              parentId: node.parentId,
              headerId: node._id,
              code: '',
              name: `Total ${node.name}`,
              amount: node.balance,
              depth,
              level: node.level,
              isGroup: node.isGroup,
              hasChildren: false,
              rowType: 'SUBTOTAL'
            });
          }
        }
        return rows;
      };

      return {
        rows: flatten(roots),
        total: Number(sectionTotal.toFixed(2))
      };
    };

    const assets = buildSectionTree('Asset');
    const liabilities = buildSectionTree('Liability');
    const equity = buildSectionTree('Equity');

    const netProfit = Number((totalRevenue - totalExpense).toFixed(2));
    const totalLiabilitiesAndEquity = Number(
      (liabilities.total + equity.total + netProfit).toFixed(2)
    );
    const difference = Number((assets.total - totalLiabilitiesAndEquity).toFixed(2));

    return res.status(200).json({
      success: true,
      data: {
        asOfDate: asOfDate || toDate || new Date().toISOString().slice(0, 10),
        assets,
        liabilities,
        equity,
        netProfit,
        totalLiabilitiesAndEquity,
        difference,
        isBalanced: Math.abs(difference) <= 0.01
      }
    });
  } catch (error) {
    console.error('Balance Sheet Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export default getBalanceSheet;