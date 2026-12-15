import mongoose from 'mongoose';

const purchaseSchema = new mongoose.Schema({
  supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
  items: [{
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true },
    costPrice: { type: Number, required: true }
  }],
  totalAmount: { type: Number, required: true },
  paidAmount: { type: Number, default: 0, min: 0 },
  paymentStatus: { type: String, enum: ['Unpaid', 'Partial', 'Paid'], default: 'Unpaid' },
  status: { type: String, enum: ['Pending', 'Received', 'Approved'], default: 'Pending' },
  date: { type: Date, default: Date.now },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Users', default: null },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Users', default: null }
}, { timestamps: true });

purchaseSchema.index({ supplier: 1, status: 1, paymentStatus: 1, createdAt: -1 });
purchaseSchema.index({ createdAt: -1 });

export default mongoose.model('Purchase', purchaseSchema);