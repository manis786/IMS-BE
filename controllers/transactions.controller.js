import mongoose from 'mongoose';
import Transaction from '../models/transactions.model.js'; // .js extension zaroori hai ES Modules mein
import Product from '../models/products.model.js';
import { parsePagination, buildPaginationMeta } from '../libs/pagination.js';

export const addTransaction = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    // Sahi tarike se data destructure karo
    const { product, type, quantity, price, totalAmount, refId, purchaseId, saleId, supplier, notes } = req.body;
    const qty = Number(quantity);

    if (!product || !mongoose.Types.ObjectId.isValid(product) || !type || Number.isNaN(qty) || qty === 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: "Valid product, type, and non-zero quantity are required" });
    }

    if (type !== 'ADJUSTMENT' && qty < 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: "Quantity must be positive for non-adjustment transactions" });
    }

    const unitPrice = Number(price || 0);
    const computedTotal = totalAmount !== undefined && totalAmount !== null
      ? Number(totalAmount)
      : Math.abs(qty) * unitPrice;

    const [newTransaction] = await Transaction.create([{
      product,
      type,
      quantity: qty,
      price: unitPrice,
      totalAmount: computedTotal,
      refId: refId || null,
      purchaseId: purchaseId || null,
      saleId: saleId || null,
      supplier: supplier || null,
      notes: notes || null
    }], { session });

    let stockDelta = 0;
    if (type === 'PURCHASE' || type === 'RETURN' || type === 'ADJUSTMENT') {
      stockDelta = qty;
    } else if (type === 'SALE' || type === 'WASTAGE') {
      stockDelta = -qty;
    }

    if (stockDelta !== 0) {
      await Product.findByIdAndUpdate(
        product,
        { $inc: { stock: stockDelta } },
        { session }
      );
    }

    await session.commitTransaction();
    session.endSession();

    res.status(201).json({ success: true, data: newTransaction });
  } catch (err) {
    await session.abortTransaction();
    session.endSession();
    console.error("Backend Error:", err);
    res.status(500).json({ success: false, message: err.message });
  }
};

export const getTransactionsByProduct = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.productId)) {
      return res.status(400).json({ error: "Invalid product ID format" });
    }
    const transactions = await Transaction.find({ product: req.params.productId }).sort({ createdAt: -1 });
    res.json(transactions);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch transactions" });
  }
};
export const getAllTransactions = async (req, res) => {
  try {
    const { enabled, page, limit, skip } = parsePagination(req.query);
    if (!enabled) {
      const transactions = await Transaction.find()
        .populate('product', 'name')
        .populate('customer', 'name')
        .populate('supplier', 'name')
        .sort({ createdAt: -1 });
      return res.json(transactions);
    }

    const [transactions, total] = await Promise.all([
      Transaction.find()
        .populate('product', 'name')
        .populate('customer', 'name')
        .populate('supplier', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit),
      Transaction.countDocuments()
    ]);

    return res.json({
      success: true,
      data: transactions,
      pagination: buildPaginationMeta(total, page, limit)
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch all transactions" });
  }
};