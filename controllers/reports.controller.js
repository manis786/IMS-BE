import Account from '../models/accounts.model.js';
import JournalEntry from '../models/journal.model.js';

const buildDateFilter = (fromDate, toDate) => {
  const filter = {};
  if (fromDate || toDate) {
    filter.date = {};
    if (fromDate) filter.date.$gte = new Date(`${fromDate}T00:00:00.000Z`);
    if (toDate) filter.date.$lte = new Date(`${toDate}T23:59:59.999Z`);
  }
  return filter;
};

export const getTrialBalance = async (req, res) => {
  try {
    const hideZero = req.query.hideZero === 'true';
    const { fromDate, toDate } = req.query;
    const dateMatch = buildDateFilter(fromDate, toDate);

    // 1. Fetch all accounts sorted by code
    const accounts = await Account.find({}).sort({ code: 1 }).lean();

    if (!accounts || accounts.length === 0) {
      return res.status(200).json({
        success: true,
        data: { rows: [], grandTotals: { totalDebit: 0, totalCredit: 0, isBalanced: true } }
      });
    }

    // 2. Aggregate Balances from Journal Entries (Directly matching account IDs)
    const pipeline = [];
    if (Object.keys(dateMatch).length > 0) {
      pipeline.push({ $match: dateMatch });
    }
    pipeline.push(
      { $unwind: "$lines" },
      {
        $group: {
          _id: "$lines.accountId",
          totalDebit: { $sum: "$lines.debit" },
          totalCredit: { $sum: "$lines.credit" }
        }
      }
    );
    const balances = await JournalEntry.aggregate(pipeline);

    const balanceMap = {};
    balances.forEach(b => {
      if (b._id) {
        balanceMap[b._id.toString()] = {
          debit: Number(b.totalDebit || 0),
          credit: Number(b.totalCredit || 0)
        };
      }
    });

    // 3. Build Account Map with initial balances
    const accountMap = {};
    accounts.forEach(acc => {
      const idStr = acc._id.toString();
      const b = balanceMap[idStr] || { debit: 0, credit: 0 };
      const parentIdStr = (acc.parent || acc.parentId) ? (acc.parent || acc.parentId).toString() : null;

      accountMap[idStr] = {
        _id: idStr,
        code: acc.code || '',
        name: acc.name || '',
        type: acc.type || '',
        level: Number(acc.level || 1),
        parentId: parentIdStr,
        debit: b.debit,
        credit: b.credit,
        children: []
      };
    });

    // 4. Build Strict Tree Hierarchy matching Chart of Accounts
    const tree = [];
    accounts.forEach(acc => {
      const idStr = acc._id.toString();
      const node = accountMap[idStr];
      const parentIdStr = (acc.parent || acc.parentId) ? (acc.parent || acc.parentId).toString() : null;

      if (parentIdStr && accountMap[parentIdStr]) {
        accountMap[parentIdStr].children.push(node);
      } else {
        tree.push(node);
      }
    });

    // 5. Recursive Bottom-Up Rollup (Level 3 -> Level 2 -> Level 1)
    const calculateSubtreeTotals = (node) => {
      let currentDebit = Number(node.debit || 0);
      let currentCredit = Number(node.credit || 0);

      if (node.children && node.children.length > 0) {
        let childrenDebitSum = 0;
        let childrenCreditSum = 0;

        node.children.forEach(child => {
          const childTotals = calculateSubtreeTotals(child);
          childrenDebitSum += childTotals.debit;
          childrenCreditSum += childTotals.credit;
        });

        currentDebit += childrenDebitSum;
        currentCredit += childrenCreditSum;
      }

      node.debit = currentDebit;
      node.credit = currentCredit;

      return { debit: currentDebit, credit: currentCredit };
    };

    let grandTotalDebit = 0;
    let grandTotalCredit = 0;

    tree.forEach(rootNode => {
      const rootTotals = calculateSubtreeTotals(rootNode);
      grandTotalDebit += rootTotals.debit;
      grandTotalCredit += rootTotals.credit;
    });

    // 6. Flatten Tree and Inject SUBTOTAL Rows for Folders / Parents
    const flattenReport = (nodes, depth = 0) => {
      let reportRows = [];

      nodes.forEach(node => {
        const hasChildren = node.children && node.children.length > 0;

        if (hideZero && Number(node.debit || 0) === 0 && Number(node.credit || 0) === 0) {
          return;
        }

        // Header / Folder Row (e.g. Assets, Inventory)
        reportRows.push({
          _id: node._id,
          parentId: node.parentId,
          code: node.code,
          name: node.name,
          debit: hasChildren ? null : node.debit, // Headers don't show direct debit to avoid duplication
          credit: hasChildren ? null : node.credit,
          depth: depth,
          level: node.level,
          hasChildren: hasChildren,
          rowType: hasChildren ? 'HEADER' : 'ACCOUNT'
        });

        // If it has children, process children first, then push the SUBTOTAL row
        if (hasChildren) {
          const childRows = flattenReport(node.children, depth + 1);
          reportRows = reportRows.concat(childRows);

          // Subtotal Row injected right after its children group
          reportRows.push({
            _id: `subtotal-${node._id}`,
            parentId: node.parentId,
            headerId: node._id,
            code: '',
            name: `Total ${node.name}`,
            debit: node.debit,    // Accumulated Rollup Sum
            credit: node.credit,  // Accumulated Rollup Sum
            depth: depth,
            level: node.level,
            hasChildren: false,
            rowType: 'SUBTOTAL'
          });
        }
      });

      return reportRows;
    };

    const finalRows = flattenReport(tree);

    // Preserve ledger accuracy if any journal lines reference deleted/unmapped accounts
    let unmappedDebit = 0;
    let unmappedCredit = 0;
    for (const [accId, bal] of Object.entries(balanceMap)) {
      if (!accountMap[accId]) {
        unmappedDebit += Number(bal.debit || 0);
        unmappedCredit += Number(bal.credit || 0);
      }
    }
    if (unmappedDebit > 0 || unmappedCredit > 0) {
      grandTotalDebit += unmappedDebit;
      grandTotalCredit += unmappedCredit;
      finalRows.push({
        _id: 'unmapped-accounts',
        parentId: null,
        code: 'UNMAPPED',
        name: 'Unmapped / Deleted Accounts',
        debit: unmappedDebit,
        credit: unmappedCredit,
        depth: 0,
        level: 1,
        hasChildren: false,
        rowType: 'ACCOUNT'
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        rows: finalRows,
        grandTotals: {
          totalDebit: grandTotalDebit,
          totalCredit: grandTotalCredit,
          isBalanced: Math.abs(grandTotalDebit - grandTotalCredit) < 0.01
        }
      }
    });

  } catch (error) {
    console.error("Trial Balance Error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};