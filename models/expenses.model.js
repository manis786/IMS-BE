import mongoose from 'mongoose';

const expenseSchema = new mongoose.Schema({
  title: { 
    type: String, 
    required: true, 
    trim: true 
  },
  category: { 
    type: String, 
    required: true,
    trim: true 
  },
  amount: { 
    type: Number, 
    required: true, 
    min: 0 
  },
  date: { 
    type: String, 
    required: true, 
    default: () => new Date().toISOString().split('T')[0] 
  },
  paymentMethod: { 
    type: String, 
    trim: true,
    default: 'Cash' 
  },
  status: { 
    type: String, 
    enum: ['Paid', 'Pending'], 
    default: 'Paid' 
  },
  branch: { 
    type: String, 
    default: 'Karachi HQ' 
  },
  description: { 
    type: String, 
    default: '' 
  },
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Users',
    default: null
  }
}, { timestamps: true });

expenseSchema.index({ date: -1 });
expenseSchema.index({ createdAt: -1 });
expenseSchema.index({ paymentMethod: 1, status: 1 });

const Expense = mongoose.model('Expense', expenseSchema);
export default Expense;
