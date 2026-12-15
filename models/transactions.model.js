import mongoose from 'mongoose';

const transactionSchema = new mongoose.Schema({
  // Core Data (Payment / Voucher ke waqt optional taaki validation error na aaye)
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: false, default: null },
  type: {
    type: String,
    enum: [
      'PURCHASE',
      'SALE',
      'RETURN',
      'ADJUSTMENT',
      'WASTAGE',
      'RECEIVE_PAYMENT',
      'PAY_SUPPLIER',
      'EXPENSE',
      'VOUCHER',
      ''
    ],
    required: true
  },
  quantity: { type: Number, required: false },
  price: { type: Number, required: false }, // Per unit price

  // Total Amount
  totalAmount: { type: Number, required: true },

  // Payment Mode & Mapped COA Account Tracking
  paymentMethod: {
    type: String,
    trim: true,
    default: 'Cash'
  },
  paymentBucket: {
    type: String,
    enum: ['CASH', 'BANK', 'CARD', 'CREDIT'],
    default: 'CASH'
  },
  direction: {
    type: String,
    enum: ['IN', 'OUT', null],
    default: null
  },
  accountId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Account',
    default: null
  },

  // Relations (Nullable)
  saleId: { type: mongoose.Schema.Types.ObjectId, ref: 'Sale', default: null },
  purchaseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Purchase', default: null },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', default: null },
  supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },

  // Reference & Notes
  refId: { type: String, default: null },
  notes: { type: String, default: null }

}, {
  timestamps: true
});

transactionSchema.index({ product: 1, createdAt: -1 });
transactionSchema.index({ type: 1, createdAt: -1 });
transactionSchema.index({ saleId: 1 });
transactionSchema.index({ purchaseId: 1 });
transactionSchema.index({ accountId: 1 });
transactionSchema.index({ customer: 1 });
transactionSchema.index({ supplier: 1 });

const Transaction = mongoose.model('Transaction', transactionSchema);
export default Transaction;
