import mongoose from 'mongoose';

const saleSchema = new mongoose.Schema({
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'Customer', required: false },
  invoiceNumber: { type: String, required: true, unique: true },
  date: { 
    type: String, 
    required: true,
    default: () => new Date().toISOString().split('T')[0] // Fallback agar date na aaye
  },
  subTotal: { type: Number, required: true },
  discount: { type: Number, default: 0 },
  tax: { type: Number, default: 0 },
  deliveryCharges: { type: Number, default: 0 },
  grandTotal: { type: Number, required: true },
  paidAmount: { type: Number, default: 0 },
  remainingAmount: { type: Number, default: 0 },
  paymentStatus: { type: String, enum: ['Paid', 'Partial', 'Unpaid'], default: 'Unpaid' },
  paymentMethod: { type: String, enum: ['Cash', 'Card', 'Mobile', 'Credit'], required: true },
  type: { type: String, enum: ['pos', 'credit'], default: 'pos' },
  status: { 
    type: String, 
    enum: ['paid', 'pending', 'approved', 'rejected', 'hold', 'void', 'cancelled'], 
    default: 'paid' 
  },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Users', default: null },
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Users', default: null }
}, { timestamps: true });

saleSchema.index({ customer: 1, status: 1, createdAt: -1 });
saleSchema.index({ createdAt: -1 });
saleSchema.index({ date: 1 });

const Sale = mongoose.model('Sale', saleSchema);
export default Sale;