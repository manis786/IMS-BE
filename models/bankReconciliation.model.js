import mongoose from 'mongoose';

const clearedItemSchema = new mongoose.Schema(
  {
    itemKey: { type: String, required: true },
    sourceType: { type: String, default: 'JOURNAL' },
    referenceId: { type: String, default: '' },
    date: { type: Date, default: Date.now },
    description: { type: String, default: '' },
    amount: { type: Number, default: 0 },
    clearedAt: { type: Date, default: Date.now }
  },
  { _id: false }
);

const bankReconciliationSchema = new mongoose.Schema(
  {
    accountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Account',
      required: true,
      index: true
    },
    statementDate: {
      type: Date,
      required: true,
      default: Date.now
    },
    statementBalance: {
      type: Number,
      required: true,
      default: 0
    },
    unclearedChecks: {
      type: Number,
      required: true,
      default: 0
    },
    unpaidChecks: {
      type: Number,
      required: true,
      default: 0
    },
    adjustedBankBalance: {
      type: Number,
      required: true,
      default: 0
    },
    bookBalance: {
      type: Number,
      required: true,
      default: 0
    },
    clearedBalance: {
      type: Number,
      required: true,
      default: 0
    },
    difference: {
      type: Number,
      required: true,
      default: 0
    },
    status: {
      type: String,
      enum: ['Draft', 'Reconciled'],
      default: 'Draft'
    },
    notes: {
      type: String,
      default: ''
    },
    clearedItems: {
      type: [clearedItemSchema],
      default: []
    }
  },
  { timestamps: true }
);

const BankReconciliation =
  mongoose.models.BankReconciliation ||
  mongoose.model('BankReconciliation', bankReconciliationSchema);

export default BankReconciliation;