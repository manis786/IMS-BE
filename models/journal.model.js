import mongoose from 'mongoose';

const JournalLineSchema = new mongoose.Schema({
  accountId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Account',
    required: true
  },
  debit: { type: Number, default: 0 },
  credit: { type: Number, default: 0 }
});

const JournalEntrySchema = new mongoose.Schema({
  date: { type: Date, default: Date.now, required: true },
  description: { type: String, required: true, trim: true },
  referenceType: {
    type: String,
    enum: [
      'POS_SALE',
      'CREDIT_SALE',
      'PURCHASE',
      'MANUAL',
      'RECEIVE_PAYMENT',
      'SUPPLIER_PAYMENT',
      'VOUCHER',
      'EXPENSE'
    ],
    required: true
  },
  referenceId: { type: mongoose.Schema.Types.ObjectId, required: true },
  lines: [JournalLineSchema]
}, {
  timestamps: true
});

// Double entry balancing safeguard rules
JournalEntrySchema.pre('save', function () {
  const totalDebit = this.lines.reduce((sum, line) => sum + (line.debit || 0), 0);
  const totalCredit = this.lines.reduce((sum, line) => sum + (line.credit || 0), 0);

  if (Math.abs(totalDebit - totalCredit) > 0.01) {
    throw new Error(`Accounting Rule Violation: Total Debits (${totalDebit.toFixed(2)}) must equal Total Credits (${totalCredit.toFixed(2)})`);
  }
});

JournalEntrySchema.index({ date: -1 });
JournalEntrySchema.index({ referenceId: 1, referenceType: 1 });
JournalEntrySchema.index({ 'lines.accountId': 1 });

export default mongoose.model('JournalEntry', JournalEntrySchema, 'journals');