import Sale from '../models/sale.model.js';
import Purchase from '../models/purchases.model.js';
import Product from '../models/products.model.js';
import Customer from '../models/customer.model.js';
import Supplier from '../models/suppliers.model.js';
import Expense from '../models/expenses.model.js';
import Transaction from '../models/transactions.model.js';

const MONTH_LABELS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];

const toMonthKey = (dateInput) => {
  if (!dateInput) return null;

  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    const [y, m] = dateInput.trim().split('-').map(Number);
    if (y && m >= 1 && m <= 12) {
      return `${MONTH_LABELS[m - 1]} ${y}`;
    }
  }

  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return null;
  return `${MONTH_LABELS[d.getMonth()]} ${d.getFullYear()}`;
};

const toDateStr = (dateInput) => {
  if (!dateInput) return '';
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return dateInput.trim();
  }
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().split('T')[0];
};

const formatTime12h = (dateInput) => {
  const d = new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  }).toLowerCase();
};

const buildLast6MonthsBuckets = () => {
  const now = new Date();
  const buckets = [];
  const map = {};

  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${MONTH_LABELS[d.getMonth()]} ${d.getFullYear()}`;
    const entry = {
      month: key,
      revenue: 0,
      profit: 0,
      expenses: 0,
      transactions: 0
    };
    buckets.push(entry);
    map[key] = entry;
  }

  return { buckets, map };
};

const buildLast7DaysBuckets = () => {
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const now = new Date();
  const buckets = [];
  const map = {};

  for (let i = 6; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const isoDate = `${yyyy}-${mm}-${dd}`;
    const entry = {
      day: dayNames[d.getDay()],
      date: isoDate,
      sales: 0,
      count: 0
    };
    buckets.push(entry);
    map[isoDate] = entry;
  }

  return { buckets, map };
};

export const getDashboardSummary = async (req, res) => {
  try {
    const [products, customers, suppliers, purchases, sales, expenses, transactions] =
      await Promise.all([
        Product.find({}).populate('category', 'name').lean(),
        Customer.find({}).lean(),
        Supplier.find({}).lean(),
        Purchase.find({}).lean(),
        Sale.find({}).populate('customer', 'name').lean(),
        Expense.find({}).lean(),
        Transaction.find({}, 'product type quantity totalAmount saleId createdAt').lean()
      ]);

    const { buckets: monthlyAnalytics, map: monthlyMap } = buildLast6MonthsBuckets();
    const { buckets: weeklySales, map: weeklyMap } = buildLast7DaysBuckets();

    const excludedSaleStatuses = new Set(['cancelled', 'void', 'rejected']);
    const saleStatusMap = new Map();
    const saleDateMap = new Map();
    for (const sale of sales) {
      const st = String(sale.status || '').toLowerCase();
      const sId = String(sale._id);
      saleStatusMap.set(sId, st);
      saleDateMap.set(sId, sale.date || sale.createdAt);
    }

    // Revenue & transactions from active (non-cancelled/void/rejected) sales
    for (const sale of sales) {
      const st = String(sale.status || '').toLowerCase();
      if (excludedSaleStatuses.has(st)) continue;

      const amount = Number(sale.grandTotal ?? sale.subTotal ?? 0);
      const mKey = toMonthKey(sale.date || sale.createdAt);
      if (mKey && monthlyMap[mKey]) {
        monthlyMap[mKey].revenue += amount;
        monthlyMap[mKey].transactions += 1;
      }

      const dStr = toDateStr(sale.date || sale.createdAt);
      if (dStr && weeklyMap[dStr]) {
        weeklyMap[dStr].sales += amount;
        weeklyMap[dStr].count += 1;
      }
    }

    // Expenses strictly from Expense collection (single source of truth)
    for (const exp of expenses) {
      const st = String(exp.status || 'Paid').toLowerCase();
      if (st === 'pending' || st === 'cancelled' || st === 'void') continue;

      const amount = Number(exp.amount ?? exp.totalAmount ?? 0);
      const mKey = toMonthKey(exp.date || exp.createdAt);
      if (mKey && monthlyMap[mKey]) {
        monthlyMap[mKey].expenses += amount;
      }
    }

    // Build product lookup maps (category & costPrice) and stock levels from Transactions
    const productCategoryMap = {};
    const productCostMap = {};
    const stockMap = new Map();

    for (const p of products) {
      const pId = String(p._id);
      const catName =
        (typeof p.category === 'object' && p.category?.name) ||
        (typeof p.category === 'string' && p.category) ||
        'General';
      productCategoryMap[pId] = catName;
      productCostMap[pId] = Number(p.costPrice || 0);
    }

    const monthlyCogsMap = {};
    const categoryTotals = {};

    for (const t of transactions) {
      const pId = t.product ? String(t.product) : null;
      const qty = Number(t.quantity || 0);

      if (pId) {
        const prev = stockMap.get(pId) || 0;
        if (t.type === 'PURCHASE' || t.type === 'RETURN' || t.type === 'ADJUSTMENT') {
          stockMap.set(pId, prev + qty);
        } else if (t.type === 'SALE' || t.type === 'WASTAGE') {
          stockMap.set(pId, prev - qty);
        }
      }

      if (t.type === 'SALE') {
        const linkedSaleId = t.saleId ? String(t.saleId) : null;
        if (linkedSaleId && excludedSaleStatuses.has(saleStatusMap.get(linkedSaleId))) {
          continue;
        }

        const txnDate = (linkedSaleId && saleDateMap.get(linkedSaleId)) || t.createdAt;
        const mKey = toMonthKey(txnDate);
        if (mKey && pId) {
          monthlyCogsMap[mKey] = (monthlyCogsMap[mKey] || 0) + qty * (productCostMap[pId] || 0);
        }

        const catName = (pId && productCategoryMap[pId]) || 'General';
        const lineTotal = Number(t.totalAmount || 0);
        if (lineTotal > 0) {
          categoryTotals[catName] = (categoryTotals[catName] || 0) + lineTotal;
        }
      } else if (t.type === 'RETURN' && pId) {
        const mKey = toMonthKey(t.createdAt);
        if (mKey) {
          monthlyCogsMap[mKey] = (monthlyCogsMap[mKey] || 0) - qty * (productCostMap[pId] || 0);
        }
      }
    }

    // Compute actual monthly net profit = revenue - COGS - expenses
    for (const m of monthlyAnalytics) {
      const actualCogs = Number(monthlyCogsMap[m.month] || 0);
      m.profit = Number((Number(m.revenue || 0) - actualCogs - Number(m.expenses || 0)).toFixed(2));
    }

    // Fallback if no SALE transactions had positive line amounts
    if (Object.keys(categoryTotals).length === 0) {
      for (const sale of sales) {
        const st = String(sale.status || '').toLowerCase();
        if (excludedSaleStatuses.has(st)) continue;
        const fallbackCat =
          products.length === 1 ? productCategoryMap[String(products[0]._id)] : 'General';
        const amount = Number(sale.grandTotal ?? sale.subTotal ?? 0);
        categoryTotals[fallbackCat] = (categoryTotals[fallbackCat] || 0) + amount;
      }
    }

    const categoryPalette = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4'];
    const categoryDistribution = Object.entries(categoryTotals).map(([name, value], idx) => ({
      name,
      value,
      color: categoryPalette[idx % categoryPalette.length]
    }));

    // Payment method share from active sales
    const paymentTotals = {};
    for (const sale of sales) {
      const st = String(sale.status || '').toLowerCase();
      if (excludedSaleStatuses.has(st)) continue;
      const method = sale.paymentMethod || 'Cash';
      const amt = Number(sale.paidAmount ?? sale.grandTotal ?? sale.subTotal ?? 0);
      paymentTotals[method] = (paymentTotals[method] || 0) + amt;
    }

    const paymentPalette = {
      Cash: '#10b981',
      Card: '#3b82f6',
      Bank: '#8b5cf6',
      Mobile: '#06b6d4',
      Credit: '#f59e0b'
    };
    const paymentMethodShare = Object.entries(paymentTotals).map(([name, value], idx) => ({
      name,
      value,
      color: paymentPalette[name] || categoryPalette[idx % categoryPalette.length]
    }));

    // Stock levels breakdown (using Transaction-derived stock with Product.stock fallback)
    let inStock = 0;
    let lowStock = 0;
    let outOfStock = 0;

    const enrichedProducts = products.map((p) => {
      const idStr = String(p._id);
      const qty = stockMap.has(idStr) ? stockMap.get(idStr) : Number(p.stock ?? p.quantity ?? 0);
      const minSt = Number(p.minStock ?? 10);
      if (qty <= 0) {
        outOfStock += 1;
      } else if (qty <= minSt) {
        lowStock += 1;
      } else {
        inStock += 1;
      }
      return { ...p, stock: qty };
    });

    const stockLevels = [
      { name: 'In Stock', value: inStock, color: '#10b981' },
      { name: 'Low Stock', value: lowStock, color: '#f59e0b' },
      { name: 'Out of Stock', value: outOfStock, color: '#ef4444' }
    ];

    // Recent transactions (latest 10 sales)
    const sortedSales = [...sales].sort(
      (a, b) => new Date(b.createdAt || b.date || 0) - new Date(a.createdAt || a.date || 0)
    );

    const recentTransactions = sortedSales.slice(0, 10).map((s) => ({
      id: s.invoiceNumber || String(s._id),
      date: toDateStr(s.date || s.createdAt),
      time: formatTime12h(s.createdAt || s.date),
      total: Number(s.grandTotal ?? s.subTotal ?? 0),
      paymentType: s.paymentMethod || 'Cash',
      customer:
        (typeof s.customer === 'object' && s.customer?.name) ||
        s.customerName ||
        'Walk-In',
      status: s.status || 'paid'
    }));

    const cleanWeeklySales = weeklySales.map(({ day, sales: sVal, count }) => ({
      day,
      sales: sVal,
      count
    }));

    return res.status(200).json({
      products: enrichedProducts,
      customers,
      suppliers,
      purchases,
      sales,
      monthlyAnalytics,
      weeklySales: cleanWeeklySales,
      categoryDistribution,
      paymentMethodShare,
      stockLevels,
      recentTransactions,
      transactionCount: transactions.length
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};