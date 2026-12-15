import mongoose from 'mongoose';

const clearedItemSchema = new mongoose.Schema(
  {
    itemKey: { type: String, required: true, trim: true },
    sourceType: { type: String, enum: ['JOURNAL', 'TRANSACTION'], required: true },
    referenceId: { type: String, required: true, trim: true },
    date: { type: Date, required: true },
    description: { type: String, default: '', trim: true },
    amount: { type: Number, required: true }, // positive = inflow/debit, negative = outflow/credit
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
      required: true
    },
    statementBalance: {
      type: Number,
      required: true
    },
    bookBalance: {
      type: Number,
      required: true
    },
    clearedBalance: {
      type: Number,
      required: true
    },
    difference: {
      type: Number,
      required: true
    },
    status: {
      type: String,
      enum: ['Draft', 'Reconciled'],
      default: 'Draft'
    },
    notes: {
      type: String,
      default: '',
      trim: true
    },
    clearedItems: [clearedItemSchema]
  },
  { timestamps: true }
);

bankReconciliationSchema.index({ accountId: 1, statementDate: -1 });

const BankReconciliation = mongoose.model('BankReconciliation', bankReconciliationSchema);

export default BankReconciliation;
