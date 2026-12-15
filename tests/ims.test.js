process.env.NODE_ENV = process.env.NODE_ENV || 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

const { default: app } = await import('../index.js');
import configs from '../config/config.js';
import { generateOtp } from '../libs/generateOTP.js';
import { parsePagination, buildPaginationMeta } from '../libs/pagination.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';
import { securityHeaders, createRateLimiter } from '../middleware/security.middleware.js';

import Account from '../models/accounts.model.js';
import Customer from '../models/customer.model.js';
import Expense from '../models/expenses.model.js';
import JournalEntry from '../models/journal.model.js';
import Product from '../models/products.model.js';
import Purchase from '../models/purchases.model.js';
import Sale from '../models/sale.model.js';
import Supplier from '../models/suppliers.model.js';
import Transaction from '../models/transactions.model.js';
import Users from '../models/users.models.js';
import Voucher from '../models/voucher.model.js';

import { seedSystemAccounts, deleteAccount } from '../controllers/accounts.controller.js';
import { deleteCategory } from '../controllers/categories.controller.js';
import { updateCustomer, deleteCustomer } from '../controllers/customer.controller.js';
import { getDashboardSummary } from '../controllers/dashboard.controller.js';
import { deleteExpense } from '../controllers/expenses.controller.js';
import { getProfitAndLoss } from '../controllers/getProfitAndLoss.js';
import {
  getDailyCashRegister,
  getItemCardexLedger,
  getPeakHourAnalytics
} from '../controllers/operationsReports.controller.js';
import { receiveCustomerPayment, paySupplierBill } from '../controllers/payments.controller.js';
import { deleteProduct } from '../controllers/products.controller.js';
import { getTrialBalance } from '../controllers/reports.controller.js';
import { deleteSale, updateSaleStatus, getAllSales } from '../controllers/sales.controller.js';
import { updateSupplier } from '../controllers/suppliers.controller.js';
import { getAllUser } from '../controllers/users.controller.js';

const makeRes = () => {
  const headers = {};
  const out = { status: null, body: null, headers };
  return {
    out,
    res: {
      setHeader(k, v) {
        headers[k.toLowerCase()] = v;
      },
      status(c) {
        out.status = c;
        return {
          json(b) {
            out.body = b;
          }
        };
      },
      json(b) {
        out.status = out.status || 200;
        out.body = b;
      }
    }
  };
};

test('Express app exports cleanly in test mode', () => {
  assert.equal(typeof app, 'function');
});

test('Security headers and rate limiter enforce limits cleanly', () => {
  const r1 = makeRes();
  let nextHit = false;
  securityHeaders({}, r1.res, () => { nextHit = true; });
  assert.equal(nextHit, true);
  assert.equal(r1.out.headers['x-content-type-options'], 'nosniff');
  assert.equal(r1.out.headers['x-frame-options'], 'DENY');

  const limiter = createRateLimiter({ windowMs: 60000, max: 2, message: 'Rate limited' });
  const req = { headers: {}, ip: '127.0.0.1' };

  let passed = 0;
  limiter(req, makeRes().res, () => { passed++; });
  limiter(req, makeRes().res, () => { passed++; });
  const blocked = makeRes();
  limiter(req, blocked.res, () => { passed++; });

  assert.equal(passed, 2);
  assert.equal(blocked.out.status, 429);
  assert.equal(blocked.out.body.success, false);
  assert.ok(blocked.out.headers['retry-after']);
});

test('Auth & RBAC middleware enforce JWT, active flag, and roles', async () => {
  const rMissing = makeRes();
  let nextCalled = false;
  await authenticate({ headers: {} }, rMissing.res, () => { nextCalled = true; });
  assert.equal(rMissing.out.status, 401);
  assert.equal(nextCalled, false);

  const origFindById = Users.findById;
  try {
    const uid = new mongoose.Types.ObjectId();
    const token = jwt.sign({ id: String(uid), role: 'CASHIER' }, configs.JWT_SECRET, { expiresIn: '1h' });

    Users.findById = () => ({
      select: () => ({
        lean: async () => ({ _id: uid, userName: 'u1', role: 'CASHIER', isActive: false })
      })
    });
    const rInactive = makeRes();
    await authenticate({ headers: { authorization: `Bearer ${token}` } }, rInactive.res, () => { nextCalled = true; });
    assert.equal(rInactive.out.status, 403);

    Users.findById = () => ({
      select: () => ({
        lean: async () => ({ _id: uid, userName: 'u1', role: 'CASHIER', isActive: true })
      })
    });
    const req = { headers: { authorization: `Bearer ${token}` } };
    await authenticate(req, makeRes().res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(req.user.role, 'CASHIER');

    const rDenied = makeRes();
    let rbacNext = false;
    authorizeRoles('ADMIN', 'MANAGER')(req, rDenied.res, () => { rbacNext = true; });
    assert.equal(rDenied.out.status, 403);
    assert.equal(rbacNext, false);

    authorizeRoles('ADMIN', 'CASHIER')(req, makeRes().res, () => { rbacNext = true; });
    assert.equal(rbacNext, true);
  } finally {
    Users.findById = origFindById;
  }
});

test('Schema contracts: Purchase, Product, Expense, Sale, OTP', async () => {
  const po = new Purchase({
    supplier: new mongoose.Types.ObjectId(),
    items: [{ product: new mongoose.Types.ObjectId(), quantity: 2, costPrice: 100 }],
    totalAmount: 200,
    paidAmount: 100,
    paymentStatus: 'Partial'
  });
  assert.equal(po.toObject().paidAmount, 100);
  assert.equal(po.toObject().paymentStatus, 'Partial');

  const prod = new Product({
    name: 'Item',
    category: new mongoose.Types.ObjectId(),
    costPrice: 10,
    salePrice: 15,
    stock: 25
  });
  assert.equal(prod.toObject().stock, 25);

  for (const pm of ['Cash', 'Bank Transfer', 'Credit Card', 'Cheque', 'EasyPaisa', 'Bank', 'Card', 'Mobile', 'Credit']) {
    const exp = new Expense({ title: 'Test', category: 'Utilities', amount: 100, paymentMethod: pm });
    await exp.validate();
  }

  const sale = new Sale({
    invoiceNumber: 'INV-1',
    subTotal: 100,
    grandTotal: 100,
    paymentMethod: 'Cash',
    createdBy: new mongoose.Types.ObjectId()
  });
  assert.ok(sale.toObject().createdBy);

  assert.match(generateOtp(), /^\d{4}$/);
});

test('Sales deleteSale and updateSaleStatus("void") reverse stock, balance, and journals', async () => {
  const origStartSession = mongoose.startSession;
  const origFindById = Sale.findById;
  const origFindByIdAndDelete = Sale.findByIdAndDelete;
  const origFindByIdAndUpdate = Sale.findByIdAndUpdate;
  const origTxnFind = Transaction.find;
  const origTxnDel = Transaction.deleteMany;
  const origJeDel = JournalEntry.deleteMany;
  const origProdUpd = Product.findByIdAndUpdate;
  const origCustUpd = Customer.findByIdAndUpdate;

  try {
    mongoose.startSession = async () => ({
      startTransaction() {},
      async abortTransaction() {},
      async commitTransaction() {},
      endSession() {}
    });

    const saleId = new mongoose.Types.ObjectId();
    const custId = new mongoose.Types.ObjectId();
    const prodId = new mongoose.Types.ObjectId();
    let stockDelta = 0;
    let custDelta = 0;
    let jeDeleted = 0;

    Sale.findById = () => ({
      session: async () => ({ _id: saleId, status: 'pending', remainingAmount: 250, customer: custId })
    });
    Transaction.find = () => ({ session: async () => [{ product: prodId, quantity: 3 }] });
    Product.findByIdAndUpdate = async (id, upd) => { stockDelta += upd.$inc.stock; };
    Customer.findByIdAndUpdate = async (id, upd) => { custDelta += upd.$inc.balance; };
    Transaction.deleteMany = () => ({ session: async () => ({ deletedCount: 1 }) });
    JournalEntry.deleteMany = () => ({ session: async () => { jeDeleted++; return { deletedCount: 1 }; } });
    Sale.findByIdAndDelete = () => ({ session: async () => ({ _id: saleId }) });
    Sale.findByIdAndUpdate = async (id, upd) => ({ _id: id, ...upd });

    const rDel = makeRes();
    await deleteSale({ params: { id: String(saleId) } }, rDel.res);
    assert.equal(rDel.out.status, 200);
    assert.equal(stockDelta, 3);
    assert.equal(custDelta, -250);
    assert.equal(jeDeleted, 1);

    const rVoid = makeRes();
    await updateSaleStatus({ params: { id: String(saleId) }, body: { status: 'void' } }, rVoid.res);
    assert.equal(rVoid.out.status, 200);
    assert.equal(rVoid.out.body.updatedSale.status, 'void');
    assert.equal(stockDelta, 6);
    assert.equal(custDelta, -500);
    assert.equal(jeDeleted, 2);
  } finally {
    mongoose.startSession = origStartSession;
    Sale.findById = origFindById;
    Sale.findByIdAndDelete = origFindByIdAndDelete;
    Sale.findByIdAndUpdate = origFindByIdAndUpdate;
    Transaction.find = origTxnFind;
    Transaction.deleteMany = origTxnDel;
    JournalEntry.deleteMany = origJeDel;
    Product.findByIdAndUpdate = origProdUpd;
    Customer.findByIdAndUpdate = origCustUpd;
  }
});

test('Customer & Supplier payments post journals and sync balances', async () => {
  const origStartSession = mongoose.startSession;
  const origAccFindOne = Account.findOne;
  const origSaleFind = Sale.find;
  const origPurFind = Purchase.find;
  const origJeExists = JournalEntry.exists;
  const origTxnCreate = Transaction.create;
  const origTxnFind = Transaction.find;
  const origProdFindById = Product.findById;
  const origCustUpd = Customer.findByIdAndUpdate;
  const origSupUpd = Supplier.findByIdAndUpdate;
  const origJeSave = JournalEntry.prototype.save;

  try {
    mongoose.startSession = async () => ({
      startTransaction() {},
      async abortTransaction() {},
      async commitTransaction() {},
      endSession() {}
    });

    const cashAcc = { _id: new mongoose.Types.ObjectId(), name: 'Cash in Hand', code: '1101', isGroup: false };
    const arAcc = { _id: new mongoose.Types.ObjectId(), name: 'Accounts Receivable', code: '1201', isGroup: false };
    const apAcc = { _id: new mongoose.Types.ObjectId(), name: 'Accounts Payable', code: '2101', isGroup: false };
    const revAcc = { _id: new mongoose.Types.ObjectId(), name: 'Merchandise Sales', code: '4107', isGroup: false };
    const cogsAcc = { _id: new mongoose.Types.ObjectId(), name: 'Cost of Goods Sold', code: '5105', isGroup: false };
    const invAcc = { _id: new mongoose.Types.ObjectId(), name: 'Inventory Assets', code: '1301', isGroup: false };

    Account.findOne = (q) => {
      const s = JSON.stringify(q);
      let doc = cashAcc;
      if (s.includes('receivable')) doc = arAcc;
      else if (s.includes('payable')) doc = apAcc;
      else if (s.includes('merchandise') || s.includes('Revenue')) doc = revAcc;
      else if (s.includes('cost of goods') || s.includes('Expense')) doc = cogsAcc;
      else if (s.includes('inventory')) doc = invAcc;
      const chain = { sort: () => chain, session: () => chain, lean: async () => doc };
      return chain;
    };

    const custId = new mongoose.Types.ObjectId();
    const supId = new mongoose.Types.ObjectId();
    const prodId = new mongoose.Types.ObjectId();
    let savedSale = null;
    let savedBill = null;
    let supBalDelta = 0;

    Sale.find = () => ({
      sort: () => ({
        session: async () => [{
          _id: new mongoose.Types.ObjectId(),
          invoiceNumber: 'INV-C1',
          paymentMethod: 'Credit',
          status: 'pending',
          subTotal: 200,
          tax: 0,
          deliveryCharges: 0,
          discount: 0,
          grandTotal: 200,
          paidAmount: 0,
          remainingAmount: 200,
          paymentStatus: 'Unpaid',
          async save() { savedSale = { ...this }; return this; }
        }]
      })
    });
    Purchase.find = () => ({
      sort: () => ({
        session: async () => [{
          _id: new mongoose.Types.ObjectId(),
          totalAmount: 500,
          paidAmount: 0,
          paymentStatus: 'Unpaid',
          async save() { savedBill = { ...this }; return this; }
        }]
      })
    });

    JournalEntry.exists = () => ({ session: async () => null });
    Transaction.find = () => ({ session: async () => [{ product: prodId, quantity: 2 }] });
    Product.findById = () => ({ session: async () => ({ _id: prodId, costPrice: 60 }) });
    Customer.findByIdAndUpdate = async () => ({});
    Supplier.findByIdAndUpdate = async (id, upd) => { supBalDelta += upd.$inc.balance; return {}; };
    Transaction.create = async (docs) => [{ _id: new mongoose.Types.ObjectId(), ...docs[0] }];

    const posted = [];
    JournalEntry.prototype.save = async function () {
      posted.push(this.referenceType);
      return this;
    };

    const rCust = makeRes();
    await receiveCustomerPayment({
      body: { customerId: String(custId), amountPaid: 100, paymentMethod: 'Cash', referenceNo: 'R-1' }
    }, rCust.res);
    assert.equal(rCust.out.status, 200);
    assert.equal(savedSale.paymentStatus, 'Partial');
    assert.equal(savedSale.status, 'approved');
    assert.deepEqual(posted, ['CREDIT_SALE', 'RECEIVE_PAYMENT']);

    const rSup = makeRes();
    await paySupplierBill({
      body: { supplierId: String(supId), amountPaid: 300, paymentMethod: 'Cash', referenceNo: 'S-1' }
    }, rSup.res);
    assert.equal(rSup.out.status, 200);
    assert.equal(savedBill.paidAmount, 300);
    assert.equal(savedBill.paymentStatus, 'Partial');
    assert.equal(supBalDelta, -300);
    assert.deepEqual(posted, ['CREDIT_SALE', 'RECEIVE_PAYMENT', 'SUPPLIER_PAYMENT']);
  } finally {
    mongoose.startSession = origStartSession;
    Account.findOne = origAccFindOne;
    Sale.find = origSaleFind;
    Purchase.find = origPurFind;
    JournalEntry.exists = origJeExists;
    Transaction.create = origTxnCreate;
    Transaction.find = origTxnFind;
    Product.findById = origProdFindById;
    Customer.findByIdAndUpdate = origCustUpd;
    Supplier.findByIdAndUpdate = origSupUpd;
    JournalEntry.prototype.save = origJeSave;
  }
});

test('Expenses deleteExpense cleans up Expense, JournalEntry, and Transaction', async () => {
  const origStartSession = mongoose.startSession;
  const origExpDel = Expense.findByIdAndDelete;
  const origJeDel = JournalEntry.deleteMany;
  const origTxnDel = Transaction.deleteMany;

  try {
    mongoose.startSession = async () => ({
      startTransaction() {},
      async abortTransaction() {},
      async commitTransaction() {},
      endSession() {}
    });
    const expId = new mongoose.Types.ObjectId();
    let jeOk = false;
    let txnOk = false;
    Expense.findByIdAndDelete = () => ({ session: async () => ({ _id: expId }) });
    JournalEntry.deleteMany = (q) => ({
      session: async () => { jeOk = q.referenceType === 'EXPENSE' && String(q.referenceId) === String(expId); return { deletedCount: 1 }; }
    });
    Transaction.deleteMany = (q) => ({
      session: async () => { txnOk = q.type === 'EXPENSE' && q.refId === `EXP-${String(expId).slice(-6)}`; return { deletedCount: 1 }; }
    });

    const r = makeRes();
    await deleteExpense({ params: { id: String(expId) } }, r.res);
    assert.equal(r.out.status, 200);
    assert.equal(jeOk, true);
    assert.equal(txnOk, true);
  } finally {
    mongoose.startSession = origStartSession;
    Expense.findByIdAndDelete = origExpDel;
    JournalEntry.deleteMany = origJeDel;
    Transaction.deleteMany = origTxnDel;
  }
});

test('Reports (Cash Register, Cardex, P&L, Trial Balance, Peak Hours, Dashboard)', async () => {
  const origTxnFind = Transaction.find;
  const origExpFind = Expense.find;
  const origAccFind = Account.find;
  const origJeAgg = JournalEntry.aggregate;
  const origProdFind = Product.find;
  const origCustFind = Customer.find;
  const origSupFind = Supplier.find;
  const origPurFind = Purchase.find;
  const origSaleFind = Sale.find;

  try {
    const today = '2026-12-16';
    const ts = new Date('2026-12-16T05:30:00.000Z');
    const prodId = new mongoose.Types.ObjectId();
    const saleId = new mongoose.Types.ObjectId();

    Transaction.find = () => ({
      sort: () => ({
        lean: async () => [{
          _id: new mongoose.Types.ObjectId(),
          type: 'VOUCHER',
          totalAmount: 500,
          paymentMethod: 'Cash',
          paymentBucket: 'CASH',
          direction: 'OUT',
          refId: 'CP-2026-001',
          notes: 'Office Tea & Snacks',
          createdAt: ts
        }]
      })
    });
    Expense.find = () => ({
      sort: () => ({
        lean: async () => [{
          _id: new mongoose.Types.ObjectId(),
          title: 'Office Tea & Snacks',
          category: 'Office Supplies',
          amount: 500,
          date: today,
          paymentMethod: 'Cash',
          status: 'Paid',
          description: 'Auto-synced [VOUCHER:CP-2026-001]',
          createdAt: ts
        }]
      })
    });
    const rCash = makeRes();
    await getDailyCashRegister({ query: { date: today, openingCash: 1000 } }, rCash.res);
    assert.equal(rCash.out.body.data.closingCash, 500);
    assert.equal(rCash.out.body.data.rows.length, 1);

    Transaction.find = () => ({
      populate: () => ({
        sort: () => ({
          lean: async () => [{
            _id: new mongoose.Types.ObjectId(),
            product: { _id: prodId, name: 'Widget A' },
            type: 'PURCHASE',
            quantity: 10,
            createdAt: ts
          }]
        })
      })
    });
    const rCardex = makeRes();
    await getItemCardexLedger({ query: { item: 'ALL' } }, rCardex.res);
    assert.equal(rCardex.out.body.data.rows.length, 1);
    assert.equal(rCardex.out.body.data.rows[0].movementType, 'PURCHASE IN');
    assert.equal(rCardex.out.body.data.rows[0].balance, 10);

    Transaction.find = () => ({
      lean: async () => [
        { _id: new mongoose.Types.ObjectId(), type: 'SALE', saleId, totalAmount: 300, createdAt: ts },
        { _id: new mongoose.Types.ObjectId(), type: 'SALE', saleId, totalAmount: 120, createdAt: ts }
      ]
    });
    const rPeak = makeRes();
    await getPeakHourAnalytics({ query: {} }, rPeak.res);
    assert.equal(rPeak.out.body.data.rows[0].ordersCount, 1);
    assert.equal(rPeak.out.body.data.rows[0].hour, 10);

    let pnlFilter = null;
    JournalEntry.aggregate = async () => [];
    Account.find = (q) => {
      pnlFilter = q;
      return { sort: () => ({ lean: async () => [] }) };
    };
    await getProfitAndLoss({ query: { hideZero: 'false' } }, makeRes().res);
    assert.equal(pnlFilter.isGroup, false);

    const acc1 = new mongoose.Types.ObjectId();
    const deletedAcc = new mongoose.Types.ObjectId();
    Account.find = () => ({
      sort: () => ({ lean: async () => [{ _id: acc1, code: '1101', name: 'Cash', type: 'Asset', level: 3, parent: null }] })
    });
    JournalEntry.aggregate = async () => [
      { _id: acc1, totalDebit: 500, totalCredit: 0 },
      { _id: deletedAcc, totalDebit: 0, totalCredit: 500 }
    ];
    const rTb = makeRes();
    await getTrialBalance({ query: { fromDate: '2026-12-01', toDate: '2026-12-31' } }, rTb.res);
    assert.equal(rTb.out.body.data.grandTotals.isBalanced, true);
    assert.ok(rTb.out.body.data.rows.some(r => r.code === 'UNMAPPED'));

    const now = new Date();
    Product.find = () => ({
      populate: () => ({
        lean: async () => [{ _id: prodId, name: 'Milk', costPrice: 100, salePrice: 150, minStock: 5, category: { name: 'Dairy' } }]
      })
    });
    Customer.find = () => ({ lean: async () => [] });
    Supplier.find = () => ({ lean: async () => [] });
    Purchase.find = () => ({ lean: async () => [] });
    Sale.find = () => ({
      populate: () => ({
        lean: async () => [{ _id: saleId, invoiceNumber: 'INV-1', grandTotal: 300, paidAmount: 300, paymentMethod: 'Cash', status: 'paid', createdAt: now }]
      })
    });
    Expense.find = () => ({ lean: async () => [{ _id: new mongoose.Types.ObjectId(), amount: 50, status: 'Paid', createdAt: now }] });
    Transaction.find = () => ({
      lean: async () => [
        { _id: new mongoose.Types.ObjectId(), product: prodId, type: 'PURCHASE', quantity: 20, createdAt: now },
        { _id: new mongoose.Types.ObjectId(), product: prodId, type: 'SALE', quantity: 2, totalAmount: 300, saleId, createdAt: now }
      ]
    });
    const rDash = makeRes();
    await getDashboardSummary({}, rDash.res);
    const curMonth = rDash.out.body.monthlyAnalytics[rDash.out.body.monthlyAnalytics.length - 1];
    assert.equal(curMonth.profit, 50); // 300 - 2*100 - 50 = 50
    assert.equal(rDash.out.body.categoryDistribution[0].name, 'Dairy');
  } finally {
    Transaction.find = origTxnFind;
    Expense.find = origExpFind;
    Account.find = origAccFind;
    JournalEntry.aggregate = origJeAgg;
    Product.find = origProdFind;
    Customer.find = origCustFind;
    Supplier.find = origSupFind;
    Purchase.find = origPurFind;
    Sale.find = origSaleFind;
  }
});

test('COA, entity guards, users response envelope, and pagination', async () => {
  const origAccDelMany = Account.deleteMany;
  const origAccFindById = Account.findById;
  const origAccFindOne = Account.findOne;
  const origTxnExists = Transaction.exists;
  const origJeExists = JournalEntry.exists;
  const origVouExists = Voucher.exists;
  const origCustUpd = Customer.findByIdAndUpdate;
  const origCustFindById = Customer.findById;
  const origSupUpd = Supplier.findByIdAndUpdate;
  const origProdExists = Product.exists;
  const origPurExists = Purchase.exists;
  const origUserFind = Users.find;
  const origSaleFind = Sale.find;
  const origSaleCount = Sale.countDocuments;

  try {
    let wiped = false;
    Account.deleteMany = async () => { wiped = true; };
    const rSeed = makeRes();
    await seedSystemAccounts({ body: {}, query: {} }, rSeed.res);
    assert.equal(rSeed.out.status, 400);
    assert.equal(wiped, false);

    const accId = new mongoose.Types.ObjectId();
    Account.findById = async () => ({ _id: accId, code: '5205', name: 'Office Supplies' });
    Account.findOne = async () => null;
    Transaction.exists = async () => null;
    JournalEntry.exists = async () => ({ _id: new mongoose.Types.ObjectId() });
    Voucher.exists = async () => null;
    const rDelAcc = makeRes();
    await deleteAccount({ params: { id: String(accId) } }, rDelAcc.res);
    assert.equal(rDelAcc.out.status, 400);

    let capturedCust = null;
    Customer.findByIdAndUpdate = async (id, data) => { capturedCust = data; return { _id: id, ...data }; };
    await updateCustomer({ params: { id: String(new mongoose.Types.ObjectId()) }, body: { name: 'Ali', balance: 999 } }, makeRes().res);
    assert.equal(capturedCust.balance, undefined);

    Customer.findById = async () => ({ _id: new mongoose.Types.ObjectId(), balance: 100 });
    const rDelCust = makeRes();
    await deleteCustomer({ params: { id: String(new mongoose.Types.ObjectId()) } }, rDelCust.res);
    assert.equal(rDelCust.out.status, 400);

    let capturedSup = null;
    Supplier.findByIdAndUpdate = async (id, data) => { capturedSup = data; return { _id: id, ...data }; };
    await updateSupplier({ params: { id: String(new mongoose.Types.ObjectId()) }, body: { name: 'S1', balance: 0, totalOrders: 5 } }, makeRes().res);
    assert.equal(capturedSup.balance, undefined);
    assert.equal(capturedSup.totalOrders, undefined);

    Product.exists = async () => ({ _id: new mongoose.Types.ObjectId() });
    const rDelCat = makeRes();
    await deleteCategory({ params: { id: String(new mongoose.Types.ObjectId()) } }, rDelCat.res);
    assert.equal(rDelCat.out.status, 400);

    Transaction.exists = async () => null;
    Purchase.exists = async () => ({ _id: new mongoose.Types.ObjectId() });
    const rDelProd = makeRes();
    await deleteProduct({ params: { id: String(new mongoose.Types.ObjectId()) } }, rDelProd.res);
    assert.equal(rDelProd.out.status, 400);

    Users.find = () => ({ select: () => ({ sort: async () => [{ userName: 'alice' }] }) });
    const rUsers = makeRes();
    await getAllUser({}, rUsers.res);
    assert.equal(rUsers.out.body.success, true);
    assert.equal(rUsers.out.body.message, 'Users Fetched');
    assert.equal(rUsers.out.body.data[0].userName, 'alice');

    assert.equal(parsePagination({}).enabled, false);
    assert.deepEqual(parsePagination({ page: '2', limit: '500' }), { enabled: true, page: 2, limit: 200, skip: 200 });
    assert.deepEqual(buildPaginationMeta(45, 2, 20), { page: 2, limit: 20, total: 45, totalPages: 3 });

    Sale.find = () => ({
      sort: () => ({
        skip: () => ({ limit: async () => [{ invoiceNumber: 'INV-2' }] })
      })
    });
    Sale.countDocuments = async () => 15;
    const rPaged = makeRes();
    await getAllSales({ query: { page: '2', limit: '5' } }, rPaged.res);
    assert.equal(rPaged.out.status, 200);
    assert.equal(rPaged.out.body.pagination.total, 15);
    assert.equal(rPaged.out.body.pagination.totalPages, 3);
  } finally {
    Account.deleteMany = origAccDelMany;
    Account.findById = origAccFindById;
    Account.findOne = origAccFindOne;
    Transaction.exists = origTxnExists;
    JournalEntry.exists = origJeExists;
    Voucher.exists = origVouExists;
    Customer.findByIdAndUpdate = origCustUpd;
    Customer.findById = origCustFindById;
    Supplier.findByIdAndUpdate = origSupUpd;
    Product.exists = origProdExists;
    Purchase.exists = origPurExists;
    Users.find = origUserFind;
    Sale.find = origSaleFind;
    Sale.countDocuments = origSaleCount;
  }
});
