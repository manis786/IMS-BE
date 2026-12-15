import mongoose from 'mongoose';

const productSchema = new mongoose.Schema({
  id: { 
    type: String, 
    unique: true, 
    sparse: true,
    default: () => `PRD-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  },
  name: { type: String, required: true },
  brand: { type: String, default: '' },
  category: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', required: true },
  costPrice: { type: Number, required: true },
  salePrice: { type: Number, required: true },
  stock: { type: Number, default: 0 },
  minStock: { type: Number, default: 10 },
  barcode: { type: String, default: '' },
  status: { type: String, default: "active" }
}, { timestamps: true });

productSchema.index({ category: 1 });
productSchema.index({ status: 1, name: 1 });

const Product = mongoose.model('Product', productSchema);

export default Product