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

    const accounts = await Account.find({}).sort({ code: 1 }).lean();

    if (!accounts || accounts.length === 0) {
      return res.status(200).json({
        success: true,
        data: {
          rows: [],
          grandTotals: {
            openingDebit: 0,
            openingCredit: 0,
            periodDebit: 0,
            periodCredit: 0,
            closingDebit: 0,
            closingCredit: 0,
            isBalanced: true
          }
        }
      });
    }

    const fromDateObj = fromDate ? new Date(`${fromDate}T00:00:00.000Z`) : null;
    const toDateObj = toDate ? new Date(`${toDate}T23:59:59.999Z`) : null;

    const openingMatch = fromDateObj ? { date: { $lt: fromDateObj } } : null;
    const periodMatch = {};
    if (fromDateObj) periodMatch.$gte = fromDateObj;
    if (toDateObj) periodMatch.$lte = toDateObj;

    const facetStages = {
      period: [
        ...(Object.keys(periodMatch).length > 0 ? [{ $match: { date: periodMatch } }] : []),
        { $unwind: '$lines' },
        {
          $group: {
            _id: '$lines.accountId',
            totalDebit: { $sum: { $ifNull: ['$lines.debit', 0] } },
            totalCredit: { $sum: { $ifNull: ['$lines.credit', 0] } }
          }
        }
      ]
    };

    if (openingMatch) {
      facetStages.opening = [
        { $match: openingMatch },
        { $unwind: '$lines' },
        {
          $group: {
            _id: '$lines.accountId',
            totalDebit: { $sum: { $ifNull: ['$lines.debit', 0] } },
            totalCredit: { $sum: { $ifNull: ['$lines.credit', 0] } }
          }
        }
      ];
    }

    const [aggResult] = await JournalEntry.aggregate([{ $facet: facetStages }]);

    const rawMap = {};
    const ensureRaw = (id) => {
      if (!rawMap[id]) {
        rawMap[id] = {
          openDr: 0,
          openCr: 0,
          periodDebit: 0,
          periodCredit: 0
        };
      }
      return rawMap[id];
    };

    (aggResult?.opening || []).forEach((b) => {
      if (!b._id) return;
      const e = ensureRaw(b._id.toString());
      e.openDr = Number(b.totalDebit || 0);
      e.openCr = Number(b.totalCredit || 0);
    });

    (aggResult?.period || []).forEach((b) => {
      if (!b._id) return;
      const e = ensureRaw(b._id.toString());
      e.periodDebit = Number(b.totalDebit || 0);
      e.periodCredit = Number(b.totalCredit || 0);
    });

    const toNetDrCr = (netVal) => {
      const n = Number(netVal || 0);
      if (Math.abs(n) < 0.005) return { debit: 0, credit: 0 };
      return n > 0
        ? { debit: Number(n.toFixed(2)), credit: 0 }
        : { debit: 0, credit: Number(Math.abs(n).toFixed(2)) };
    };

    const accountMap = {};
    accounts.forEach((acc) => {
      const idStr = acc._id.toString();
      const r = rawMap[idStr] || { openDr: 0, openCr: 0, periodDebit: 0, periodCredit: 0 };
      const parentIdStr = acc.parent || acc.parentId ? (acc.parent || acc.parentId).toString() : null;

      const openingNet = r.openDr - r.openCr;
      const closingNet = openingNet + (r.periodDebit - r.periodCredit);

      const openSplit = toNetDrCr(openingNet);
      const closeSplit = toNetDrCr(closingNet);

      accountMap[idStr] = {
        _id: idStr,
        code: acc.code || '',
        name: acc.name || '',
        type: acc.type || '',
        level: Number(acc.level || 1),
        isGroup: Boolean(acc.isGroup),
        parentId: parentIdStr,
        openingNet,
        closingNet,
        openingDebit: openSplit.debit,
        openingCredit: openSplit.credit,
        periodDebit: Number(r.periodDebit.toFixed(2)),
        periodCredit: Number(r.periodCredit.toFixed(2)),
        closingDebit: closeSplit.debit,
        closingCredit: closeSplit.credit,
        children: []
      };
    });

    const tree = [];
    accounts.forEach((acc) => {
      const idStr = acc._id.toString();
      const node = accountMap[idStr];
      const parentIdStr = acc.parent || acc.parentId ? (acc.parent || acc.parentId).toString() : null;

      if (parentIdStr && accountMap[parentIdStr]) {
        accountMap[parentIdStr].children.push(node);
      } else {
        tree.push(node);
      }
    });

    const calculateSubtreeTotals = (node) => {
      let openNet = Number(node.openingNet || 0);
      let closeNet = Number(node.closingNet || 0);
      let pd = Number(node.periodDebit || 0);
      let pc = Number(node.periodCredit || 0);

      if (node.children && node.children.length > 0) {
        node.children.forEach((child) => {
          const ct = calculateSubtreeTotals(child);
          openNet += ct.openingNet;
          closeNet += ct.closingNet;
          pd += ct.periodDebit;
          pc += ct.periodCredit;
        });
      }

      const openSplit = toNetDrCr(openNet);
      const closeSplit = toNetDrCr(closeNet);

      node.openingNet = Number(openNet.toFixed(2));
      node.closingNet = Number(closeNet.toFixed(2));
      node.openingDebit = openSplit.debit;
      node.openingCredit = openSplit.credit;
      node.periodDebit = Number(pd.toFixed(2));
      node.periodCredit = Number(pc.toFixed(2));
      node.closingDebit = closeSplit.debit;
      node.closingCredit = closeSplit.credit;

      return {
        openingNet: node.openingNet,
        closingNet: node.closingNet,
        periodDebit: node.periodDebit,
        periodCredit: node.periodCredit
      };
    };

    const grandTotals = {
      openingDebit: 0,
      openingCredit: 0,
      periodDebit: 0,
      periodCredit: 0,
      closingDebit: 0,
      closingCredit: 0
    };

    tree.forEach((rootNode) => {
      calculateSubtreeTotals(rootNode);
      grandTotals.openingDebit += Number(rootNode.openingDebit || 0);
      grandTotals.openingCredit += Number(rootNode.openingCredit || 0);
      grandTotals.periodDebit += Number(rootNode.periodDebit || 0);
      grandTotals.periodCredit += Number(rootNode.periodCredit || 0);
      grandTotals.closingDebit += Number(rootNode.closingDebit || 0);
      grandTotals.closingCredit += Number(rootNode.closingCredit || 0);
    });

    const flattenReport = (nodes, depth = 0) => {
      let reportRows = [];

      nodes.forEach((node) => {
        const hasChildren = node.children && node.children.length > 0;
        const allZero =
          Math.abs(node.openingDebit) < 0.005 &&
          Math.abs(node.openingCredit) < 0.005 &&
          Math.abs(node.periodDebit) < 0.005 &&
          Math.abs(node.periodCredit) < 0.005 &&
          Math.abs(node.closingDebit) < 0.005 &&
          Math.abs(node.closingCredit) < 0.005;

        if (hideZero && allZero) return;

        reportRows.push({
          _id: node._id,
          parentId: node.parentId,
          code: node.code,
          name: node.name,
          openingDebit: hasChildren ? null : node.openingDebit,
          openingCredit: hasChildren ? null : node.openingCredit,
          periodDebit: hasChildren ? null : node.periodDebit,
          periodCredit: hasChildren ? null : node.periodCredit,
          closingDebit: hasChildren ? null : node.closingDebit,
          closingCredit: hasChildren ? null : node.closingCredit,
          debit: hasChildren ? null : node.closingDebit,
          credit: hasChildren ? null : node.closingCredit,
          depth,
          level: node.level,
          isGroup: node.isGroup,
          hasChildren,
          rowType: hasChildren ? 'HEADER' : 'ACCOUNT'
        });

        if (hasChildren) {
          reportRows = reportRows.concat(flattenReport(node.children, depth + 1));

          reportRows.push({
            _id: `subtotal-${node._id}`,
            parentId: node.parentId,
            headerId: node._id,
            code: '',
            name: `Total ${node.name}`,
            openingDebit: node.openingDebit,
            openingCredit: node.openingCredit,
            periodDebit: node.periodDebit,
            periodCredit: node.periodCredit,
            closingDebit: node.closingDebit,
            closingCredit: node.closingCredit,
            debit: node.closingDebit,
            credit: node.closingCredit,
            depth,
            level: node.level,
            isGroup: node.isGroup,
            hasChildren: false,
            rowType: 'SUBTOTAL'
          });
        }
      });

      return reportRows;
    };

    const finalRows = flattenReport(tree);

    grandTotals.openingDebit = Number(grandTotals.openingDebit.toFixed(2));
    grandTotals.openingCredit = Number(grandTotals.openingCredit.toFixed(2));
    grandTotals.periodDebit = Number(grandTotals.periodDebit.toFixed(2));
    grandTotals.periodCredit = Number(grandTotals.periodCredit.toFixed(2));
    grandTotals.closingDebit = Number(grandTotals.closingDebit.toFixed(2));
    grandTotals.closingCredit = Number(grandTotals.closingCredit.toFixed(2));
    grandTotals.isBalanced =
      Math.abs(grandTotals.openingDebit - grandTotals.openingCredit) < 0.01 &&
      Math.abs(grandTotals.periodDebit - grandTotals.periodCredit) < 0.01 &&
      Math.abs(grandTotals.closingDebit - grandTotals.closingCredit) < 0.01;

    return res.status(200).json({
      success: true,
      data: {
        rows: finalRows,
        grandTotals
      }
    });
  } catch (error) {
    console.error('Trial Balance Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};