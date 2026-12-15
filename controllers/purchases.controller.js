import mongoose from 'mongoose';
import Purchase from '../models/purchases.model.js';
import Product from '../models/products.model.js';
import Supplier from '../models/suppliers.model.js';
import Transaction from '../models/transactions.model.js';
import Account from '../models/accounts.model.js';
import { postToLedger } from '../libs/journalHelper.js';
import { resolveAccountByRole } from '../libs/paymentAccountResolver.js';
import { parsePagination, buildPaginationMeta } from '../libs/pagination.js';

// =========================================================================
// 1. ADD PURCHASE (Only Draft/Pending Order Create)
// =========================================================================
export const addPurchase = async (req, res) => {
  try {
    const { supplier, items, totalAmount } = req.body;

    if (!supplier || !mongoose.Types.ObjectId.isValid(supplier)) {
      return res.status(400).json({ success: false, message: 'Valid supplier ID is required' });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one purchase item is required' });
    }

    let computedTotal = 0;
    for (const item of items) {
      const qty = Number(item.quantity);
      const cost = Number(item.costPrice);
      if (!item.product || !mongoose.Types.ObjectId.isValid(item.product) || Number.isNaN(qty) || qty <= 0 || Number.isNaN(cost) || cost < 0) {
        return res.status(400).json({ success: false, message: 'Each item must have valid product, positive quantity, and non-negative costPrice' });
      }
      computedTotal += qty * cost;
    }

    const finalTotal = totalAmount !== undefined && totalAmount !== null ? Number(totalAmount) : computedTotal;
    if (Number.isNaN(finalTotal) || finalTotal < 0) {
      return res.status(400).json({ success: false, message: 'Valid totalAmount is required' });
    }

    // Status default 'Pending' hi rahega (No Stock In, No Ledger Entry)
    const newPurchase = await Purchase.create({
      supplier,
      items,
      totalAmount: finalTotal,
      paidAmount: 0,
      paymentStatus: 'Unpaid',
      status: 'Pending',
      createdBy: req.user?._id || null
    });

    res.status(201).json({ 
      success: true, 
      message: "Purchase order created as Pending", 
      data: newPurchase 
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// =========================================================================
// 2. GET ALL PURCHASES
// =========================================================================
export const getPurchases = async (req, res) => {
  try {
    const { enabled, page, limit, skip } = parsePagination(req.query);
    if (!enabled) {
      const purchases = await Purchase.find()
        .populate('supplier', 'name')
        .populate('items.product', 'name')
        .sort({ createdAt: -1 });
      return res.status(200).json({ success: true, data: purchases });
    }

    const [purchases, total] = await Promise.all([
      Purchase.find()
        .populate('supplier', 'name')
        .populate('items.product', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Purchase.countDocuments()
    ]);

    return res.status(200).json({
      success: true,
      data: purchases,
      pagination: buildPaginationMeta(total, page, limit)
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// =========================================================================
// 3. RECEIVE & APPROVE PURCHASE (Purchase Manager Se Trigger Hoga)
// =========================================================================
export const receivePurchase = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: "Invalid Purchase Order ID" });
    }

    // A. PO Fetch Check
    const purchase = await Purchase.findById(id).session(session);
    if (!purchase) {
      await session.abortTransaction();
      session.endSession();
      return res.status(404).json({ success: false, message: "Purchase Order nahi mila" });
    }

    if (purchase.status === 'Approved' || purchase.status === 'Received') {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: "Yeh PO pehle se Approve ho chuka hai" });
    }

    // B. Status set to 'Approved'
    purchase.status = 'Approved';
    if (req.user?._id) {
      purchase.approvedBy = req.user._id;
    }
    await purchase.save({ session });

    // C. Supplier Balance & Order Count Update (Liability)
    await Supplier.findByIdAndUpdate(
      purchase.supplier,
      { $inc: { balance: purchase.totalAmount, totalOrders: 1 } },
      { session }
    );

    // D. Stock In & Operational Transaction Logs
    for (const item of purchase.items) {
      const pId = item.product;
      const qty = Number(item.quantity);
      const cost = Number(item.costPrice);
      const totalItemAmount = qty * cost;

      await Transaction.create([{
        product: pId,
        type: 'PURCHASE',
        quantity: qty,
        price: cost,
        totalAmount: totalItemAmount,
        purchaseId: purchase._id,
        supplier: purchase.supplier || null
      }], { session });

      await Product.findByIdAndUpdate(
        pId,
        { $inc: { stock: qty } },
        { session }
      );
    }

    // E. Double-Entry Ledger Posting (resolve by role first, then fallback to configured codes)
    let inventoryAccount = await resolveAccountByRole('INVENTORY', session);
    let payableAccount = await resolveAccountByRole('PAYABLE', session);

    if (!inventoryAccount && process.env.ACCOUNT_INVENTORY_CODE) {
      inventoryAccount = await Account.findOne({ code: process.env.ACCOUNT_INVENTORY_CODE }).session(session);
    }
    if (!payableAccount && process.env.ACCOUNT_PAYABLE_CODE) {
      payableAccount = await Account.findOne({ code: process.env.ACCOUNT_PAYABLE_CODE }).session(session);
    }

    if (!inventoryAccount || !payableAccount) {
      throw new Error('Accounting Error: Inventory or Accounts Payable account is missing in Chart of Accounts!');
    }

    const journalLines = [
      { accountId: inventoryAccount._id, debit: purchase.totalAmount, credit: 0 },
      { accountId: payableAccount._id, debit: 0, credit: purchase.totalAmount }
    ];

    await postToLedger({
      date: new Date(),
      description: `Approved Purchase Order - PO: PO-${purchase._id.toString().slice(-5).toUpperCase()}`,
      referenceType: 'PURCHASE',
      referenceId: purchase._id,
      lines: journalLines
    }, session);

    await session.commitTransaction();
    session.endSession();

    return res.status(200).json({
      success: true,
      message: "Purchase Approved! Stock In and Double Entry Posted Successfully.",
      data: purchase
    });

  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error("Approve Purchase Error:", error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const updatePurchaseStatus = async (req, res) => {
  const requestedStatus = req.body?.status;
  if (!requestedStatus || requestedStatus === 'Approved' || requestedStatus === 'Received') {
    return receivePurchase(req, res);
  }
  return res.status(400).json({
    success: false,
    message: `Unsupported status transition to '${requestedStatus}'. Only 'Approved' or 'Received' is supported.`
  });
};