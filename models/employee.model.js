import mongoose from 'mongoose';

const attendanceLogSchema = new mongoose.Schema(
  {
    date: {
      type: String,
      required: true,
      default: () => new Date().toISOString().split('T')[0]
    },
    status: {
      type: String,
      enum: ['Present', 'Late', 'Absent'],
      default: 'Present'
    },
    checkIn: {
      type: String,
      default: '09:00 AM'
    },
    checkOut: {
      type: String,
      default: '06:00 PM'
    },
    hours: {
      type: String,
      default: '9.0 hrs'
    }
  },
  { _id: false }
);

const employeeSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true
    },
    role: {
      type: String,
      enum: ['ADMIN', 'MANAGER', 'CASHIER', 'AUDITOR', 'STAFF'],
      default: 'STAFF'
    },
    department: {
      type: String,
      trim: true,
      default: 'Karachi HQ Showroom'
    },
    baseSalary: {
      type: Number,
      required: true,
      min: 0,
      default: 45000
    },
    phone: {
      type: String,
      trim: true,
      default: ''
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: ''
    },
    status: {
      type: String,
      enum: ['Active', 'Inactive'],
      default: 'Active'
    },
    attendance: {
      type: [attendanceLogSchema],
      default: []
    }
  },
  { timestamps: true }
);

employeeSchema.index({ createdAt: -1 });
employeeSchema.index({ role: 1, status: 1 });

const Employee = mongoose.model('Employee', employeeSchema);
export default Employee;
