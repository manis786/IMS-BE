import Transaction from '../models/transactions.model.js';
import Expense from '../models/expenses.model.js';
import Product from '../models/products.model.js';

const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Karachi';

const toDayString = (val, fallback = '') => {
  if (!val) return fallback;
  if (typeof val === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(val.trim())) {
    return val.trim();
  }
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return fallback;
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(d);
  } catch {
    return d.toISOString().split('T')[0];
  }
};

const getLocalHour = (val) => {
  const d = new Date(val || Date.now());
  if (Number.isNaN(d.getTime())) return 12;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: APP_TIMEZONE,
      hour: 'numeric',
      hour12: false
    }).formatToParts(d);
    const hourPart = parts.find((p) => p.type === 'hour')?.value;
    const h = Number(hourPart);
    if (!Number.isNaN(h)) return h === 24 ? 0 : h;
  } catch {
    // Fallback to UTC hour if Intl timeZone fails
  }
  return d.getUTCHours();
};

const getDayRange = (dateStr) => {
  const day = toDayString(dateStr, new Date().toISOString().split('T')[0]);
  return {
    day,
    start: new Date(`${day}T00:00:00.000Z`),
    end: new Date(`${day}T23:59:59.999Z`)
  };
};

const getDateRange = (fromDate, toDate) => {
  const range = {};
  if (fromDate) range.$gte = new Date(`${toDayString(fromDate)}T00:00:00.000Z`);
  if (toDate) range.$lte = new Date(`${toDayString(toDate)}T23:59:59.999Z`);
  return Object.keys(range).length > 0 ? range : null;
};

const formatHourSlot = (hour) => {
  const h = Number(hour);
  const startPeriod = h >= 12 ? 'PM' : 'AM';
  const start12 = h % 12 === 0 ? 12 : h % 12;
  const nextH = (h + 1) % 24;
  const endPeriod = nextH >= 12 ? 'PM' : 'AM';
  const end12 = nextH % 12 === 0 ? 12 : nextH % 12;
  return `${start12}:00 ${startPeriod} - ${end12}:00 ${endPeriod}`;
};

const isCashTransaction = (t) => {
  if (t.paymentBucket) {
    return t.paymentBucket === 'CASH';
  }
  const pm = String(t.paymentMethod || 'Cash').trim().toLowerCase();
  return pm === 'cash';
};

export const getDailyCashRegister = async (req, res) => {
  try {
    const { date, openingCash = 0 } = req.query;
    const openAmt = Number(openingCash || 0);
    const day = toDayString(date, new Date().toISOString().split('T')[0]);

    const paddedStart = new Date(`${day}T00:00:00.000Z`);
    paddedStart.setUTCDate(paddedStart.getUTCDate() - 1);

    const paddedEnd = new Date(`${day}T23:59:59.999Z`);
    paddedEnd.setUTCDate(paddedEnd.getUTCDate() + 1);

    const rawTxns = await Transaction.find({
      type: { $in: ['SALE', 'RECEIVE_PAYMENT', 'PAY_SUPPLIER', 'RETURN', 'VOUCHER'] },
      createdAt: { $gte: paddedStart, $lte: paddedEnd }
    })
      .sort({ createdAt: 1 })
      .lean();

    const txns = rawTxns.filter(
      (t) => toDayString(t.createdAt, day) === day && isCashTransaction(t)
    );

    const rawExps = await Expense.find({
      paymentMethod: 'Cash',
      $or: [
        { date: day },
        { createdAt: { $gte: paddedStart, $lte: paddedEnd } }
      ]
    })
      .sort({ createdAt: 1 })
      .lean();

    const exps = rawExps.filter(
      (e) =>
        (e.date || toDayString(e.createdAt, day)) === day &&
        String(e.status || 'Paid').toLowerCase() !== 'unpaid' &&
        String(e.status || 'Paid').toLowerCase() !== 'pending' &&
        !/\[VOUCHER:/i.test(String(e.description || ''))
    );

    const rawEntries = [];

    for (const t of txns) {
      const amt = Number(t.totalAmount || 0);
      const sortTime = new Date(t.createdAt || day).getTime();

      if (t.type === 'RETURN' || t.type === 'PAY_SUPPLIER') {
        rawEntries.push({
          id: String(t._id),
          time: toDayString(t.createdAt, day),
          ref: t.refId || `${t.type}-${String(t._id).slice(-6)}`,
          description:
            t.notes ||
            (t.type === 'PAY_SUPPLIER' ? 'Supplier Cash Payment' : 'Sales Return Cash Out'),
          type: 'CASH_OUT',
          cashIn: 0,
          cashOut: amt,
          sortTime
        });
      } else if (t.type === 'VOUCHER') {
        const isOutflow =
          t.direction === 'OUT'
            ? true
            : t.direction === 'IN'
            ? false
            : /^C[P]|^B[P]/i.test(String(t.refId || '')) || /payment|out/i.test(String(t.notes || ''));
        rawEntries.push({
          id: String(t._id),
          time: toDayString(t.createdAt, day),
          ref: t.refId || `VO-${String(t._id).slice(-6)}`,
          description: t.notes || 'Cash Voucher Entry',
          type: isOutflow ? 'CASH_OUT' : 'CASH_IN',
          cashIn: isOutflow ? 0 : amt,
          cashOut: isOutflow ? amt : 0,
          sortTime
        });
      } else {
        rawEntries.push({
          id: String(t._id),
          time: toDayString(t.createdAt, day),
          ref: t.refId || `${t.type || 'CASH'}-${String(t._id).slice(-6)}`,
          description:
            t.notes ||
            `${t.type === 'RECEIVE_PAYMENT' ? 'Cash Payment Received' : 'Cash Sale'}`,
          type: 'CASH_IN',
          cashIn: amt,
          cashOut: 0,
          sortTime
        });
      }
    }

    for (const e of exps) {
      rawEntries.push({
        id: String(e._id),
        time: e.date || toDayString(e.createdAt, day),
        ref: `EXP-${String(e._id).slice(-6)}`,
        description: `${e.title || 'Cash Expense'}${e.category ? ` (${e.category})` : ''}`,
        type: 'CASH_OUT',
        cashIn: 0,
        cashOut: Number(e.amount || 0),
        sortTime: new Date(e.createdAt || `${day}T12:00:00.000Z`).getTime()
      });
    }

    rawEntries.sort((a, b) => a.sortTime - b.sortTime);

    let running = openAmt;
    let totalCashIn = 0;
    let totalCashOut = 0;

    const rows = rawEntries.map(({ sortTime, ...entry }) => {
      totalCashIn += entry.cashIn;
      totalCashOut += entry.cashOut;
      running = running + entry.cashIn - entry.cashOut;
      return {
        ...entry,
        runningBalance: running
      };
    });

    const closingCash = openAmt + totalCashIn - totalCashOut;

    return res.status(200).json({
      success: true,
      data: {
        date: day,
        openingCash: openAmt,
        totalCashIn,
        totalCashOut,
        closingCash,
        rows
      }
    });
  } catch (error) {
    console.error('getDailyCashRegister error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to load Daily Cash Register.'
    });
  }
};

export const getSalesMargins = async (req, res) => {
  try {
    const { fromDate, toDate } = req.query;
    const dateRange = getDateRange(fromDate, toDate);

    const query = { type: 'SALE' };
    if (dateRange) query.createdAt = dateRange;

    const saleTxns = await Transaction.find(query)
      .populate('product', 'name id barcode costPrice salePrice')
      .lean();

    const marginMap = new Map();

    for (const txn of saleTxns) {
      const prod = txn.product && typeof txn.product === 'object' ? txn.product : null;
      const prodId = prod ? String(prod._id) : String(txn.product || txn._id);
      const name = prod?.name || txn.notes || 'Sold Item';
      const sku = prod?.barcode || prod?.id || String(prodId).slice(-6);
      const qtySold = Number(txn.quantity ?? 1);
      const revenue = Number(txn.totalAmount ?? qtySold * Number(txn.price ?? prod?.salePrice ?? 0));
      const unitCost = Number(prod?.costPrice ?? 0);
      const cogs = qtySold * unitCost;
      const profit = revenue - cogs;

      const current = marginMap.get(prodId) || {
        id: prodId,
        sku,
        name,
        qtySold: 0,
        revenue: 0,
        cogs: 0,
        profit: 0
      };

      current.qtySold += qtySold;
      current.revenue += revenue;
      current.cogs += cogs;
      current.profit += profit;
      marginMap.set(prodId, current);
    }

    const rows = Array.from(marginMap.values()).map((r) => ({
      ...r,
      marginPct: r.revenue > 0 ? (r.profit / r.revenue) * 100 : 0
    }));

    return res.status(200).json({
      success: true,
      data: { rows }
    });
  } catch (error) {
    console.error('getSalesMargins error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to load Sales & Margins report.'
    });
  }
};

export const getInventoryValuation = async (req, res) => {
  try {
    const shouldHideZero = req.query.hideZero === 'true' || req.query.hideZero === true;

    const [products, stockAgg] = await Promise.all([
      Product.find({}).populate('category', 'name').sort({ name: 1 }).lean(),
      Transaction.aggregate([
        { $match: { product: { $ne: null } } },
        {
          $group: {
            _id: '$product',
            qtyIn: {
              $sum: {
                $cond: [
                  { $in: ['$type', ['PURCHASE', 'RETURN']] },
                  { $ifNull: ['$quantity', 0] },
                  0
                ]
              }
            },
            qtyOut: {
              $sum: {
                $cond: [
                  { $in: ['$type', ['SALE', 'WASTAGE']] },
                  { $ifNull: ['$quantity', 0] },
                  0
                ]
              }
            },
            adjQty: {
              $sum: {
                $cond: [
                  { $eq: ['$type', 'ADJUSTMENT'] },
                  { $ifNull: ['$quantity', 0] },
                  0
                ]
              }
            }
          }
        }
      ])
    ]);

    const stockMap = new Map();
    for (const s of stockAgg) {
      if (s._id) {
        const onHand =
          Number(s.qtyIn || 0) - Number(s.qtyOut || 0) + Number(s.adjQty || 0);
        stockMap.set(String(s._id), onHand);
      }
    }

    const rows = [];
    for (const p of products) {
      const idStr = String(p._id);
      const qty = stockMap.has(idStr) ? stockMap.get(idStr) : Number(p.stock ?? p.quantity ?? 0);
      if (shouldHideZero && qty === 0) continue;

      const unitCost = Number(p.costPrice || 0);
      const sellPrice = Number(p.salePrice || unitCost);
      const stockValue = qty * unitCost;
      const retailValue = qty * sellPrice;

      rows.push({
        id: idStr,
        sku: p.barcode || p.id || idStr.slice(-6),
        name: p.name,
        category: p.category?.name || 'General',
        qty,
        unitCost,
        sellPrice,
        stockValue,
        retailValue
      });
    }

    return res.status(200).json({
      success: true,
      data: { rows }
    });
  } catch (error) {
    console.error('getInventoryValuation error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to load Inventory Valuation report.'
    });
  }
};

export const getItemCardexLedger = async (req, res) => {
  try {
    const { item = 'ALL', fromDate, toDate } = req.query;
    const dateRange = getDateRange(fromDate, toDate);

    const txnQuery = {
      type: { $in: ['PURCHASE', 'SALE', 'RETURN', 'ADJUSTMENT', 'WASTAGE'] }
    };
    if (dateRange) txnQuery.createdAt = dateRange;

    const txns = await Transaction.find(txnQuery)
      .populate('product', 'name id barcode')
      .sort({ createdAt: 1 })
      .lean();

    const movements = [];

    for (const t of txns) {
      const prodObj = t.product && typeof t.product === 'object' ? t.product : null;
      const itemName = prodObj?.name || t.notes || 'Inventory Item';
      if (item !== 'ALL' && itemName !== item) continue;

      const qty = Number(t.quantity || 0);
      if (!qty) continue;

      const isIn =
        t.type === 'PURCHASE' ||
        t.type === 'RETURN' ||
        (t.type === 'ADJUSTMENT' && qty > 0);
      const d = toDayString(t.createdAt);

      movements.push({
        id: `TXN-${t._id}`,
        date: d,
        ref: t.refId || (t.purchaseId ? `PO-${String(t.purchaseId).slice(-6)}` : `${t.type}-${String(t._id).slice(-6)}`),
        itemName,
        movementType:
          t.type === 'SALE'
            ? 'SALE OUT'
            : t.type === 'PURCHASE'
            ? 'PURCHASE IN'
            : `${t.type} ${isIn ? 'IN' : 'OUT'}`,
        qtyIn: isIn ? Math.abs(qty) : 0,
        qtyOut: isIn ? 0 : Math.abs(qty),
        sortTime: new Date(t.createdAt || d).getTime()
      });
    }

    movements.sort((a, b) => a.sortTime - b.sortTime);

    let balance = 0;
    const rows = movements.map(({ sortTime, ...m }) => {
      balance = balance + Number(m.qtyIn || 0) - Number(m.qtyOut || 0);
      return {
        ...m,
        balance
      };
    });

    return res.status(200).json({
      success: true,
      data: { rows }
    });
  } catch (error) {
    console.error('getItemCardexLedger error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to load Item Cardex Ledger.'
    });
  }
};

export const getPeakHourAnalytics = async (req, res) => {
  try {
    const { fromDate, toDate } = req.query;
    const dateRange = getDateRange(fromDate, toDate);

    const query = { type: 'SALE' };
    if (dateRange) query.createdAt = dateRange;

    const saleTxns = await Transaction.find(query).lean();

    const buckets = Array.from({ length: 24 }, (_, h) => ({
      id: h,
      hour: h,
      slotLabel: formatHourSlot(h),
      ordersCount: 0,
      salesAmount: 0,
      _orderIds: new Set()
    }));

    for (const txn of saleTxns) {
      const hour = getLocalHour(txn.createdAt);
      const orderKey = txn.saleId ? String(txn.saleId) : String(txn._id);
      buckets[hour]._orderIds.add(orderKey);
      buckets[hour].salesAmount += Number(txn.totalAmount || 0);
    }

    const totalSales = buckets.reduce((sum, b) => sum + b.salesAmount, 0);

    const rows = buckets
      .map(({ _orderIds, ...b }) => ({
        ...b,
        ordersCount: _orderIds.size
      }))
      .filter((b) => b.ordersCount > 0 || b.salesAmount > 0)
      .map((b) => ({
        ...b,
        sharePct: totalSales > 0 ? (b.salesAmount / totalSales) * 100 : 0
      }))
      .sort((a, b) => b.salesAmount - a.salesAmount);

    return res.status(200).json({
      success: true,
      data: { rows }
    });
  } catch (error) {
    console.error('getPeakHourAnalytics error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to load Peak-Hour Analytics.'
    });
  }
};

export const getReturnsAndVoidsLog = async (req, res) => {
  try {
    const { fromDate, toDate, type = 'ALL' } = req.query;
    const dateRange = getDateRange(fromDate, toDate);

    const query = {
      type: { $in: ['RETURN', 'WASTAGE'] }
    };
    if (dateRange) query.createdAt = dateRange;

    const txns = await Transaction.find(query).sort({ createdAt: -1 }).lean();

    const rows = txns
      .map((t) => {
        const logType = t.type === 'WASTAGE' ? 'VOID' : 'RETURN';
        return {
          id: String(t._id),
          date: toDayString(t.createdAt),
          ref: t.refId || `${logType}-${String(t._id).slice(-6)}`,
          logType,
          reason: t.notes || (logType === 'VOID' ? 'Wastage / Void Entry' : 'Customer Return'),
          cashier: 'System',
          amount: Number(t.totalAmount || 0)
        };
      })
      .filter((r) => {
        if (!type || type === 'ALL') return true;
        return r.logType === String(type).toUpperCase();
      });

    return res.status(200).json({
      success: true,
      data: { rows }
    });
  } catch (error) {
    console.error('getReturnsAndVoidsLog error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to load Returns & Voids Log.'
    });
  }
};
