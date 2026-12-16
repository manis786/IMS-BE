import mongoose from 'mongoose';

const accountSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true
    },
    code: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    level: {
      type: Number,
      enum: [1, 2, 3, 4],
      required: true
    },
    type: {
      type: String,
      enum: ['Asset', 'Liability', 'Equity', 'Revenue', 'Expense'],
      required: true
    },
    parent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Account',
      default: null
    },
    isGroup: {
      type: Boolean,
      default: true
    }
  },
  { timestamps: true }
);

accountSchema.pre('validate', function () {
  if (this.level === 4) {
    this.isGroup = false;
  } else if ([1, 2, 3].includes(this.level) && typeof this.isGroup !== 'boolean') {
    this.isGroup = true;
  }
});

const Account = mongoose.model('Account', accountSchema);

export default Account;