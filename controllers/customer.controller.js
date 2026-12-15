import mongoose from 'mongoose';
import Customer from '../models/customer.model.js';
import Sale from '../models/sale.model.js';
import Transaction from '../models/transactions.model.js';
// Create New Customer
export const createCustomer = async (req, res) => {
  try {
    const customer = new Customer(req.body);
    await customer.save();
    res.status(201).json(customer);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Get All Customers
export const getCustomers = async (req, res) => {
  try {
    const customers = await Customer.find().sort({ createdAt: -1 });
    res.json(customers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

// Update Customer (Profile & Credit Settings — balance managed via sales/payments only)
export const updateCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid Customer ID format" });
    }

    const allowedFields = ['name', 'phone', 'email', 'address', 'creditLimit', 'creditDays', 'isCreditEnabled', 'status'];
    const updateData = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) {
        updateData[key] = req.body[key];
      }
    }

    const customer = await Customer.findByIdAndUpdate(
      id, 
      updateData, 
      { new: true, runValidators: true }
    );
    if (!customer) return res.status(404).json({ error: "Customer not found" });
    
    res.json(customer);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Delete Customer
export const deleteCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid Customer ID format" });
    }

    const customer = await Customer.findById(id);
    if (!customer) return res.status(404).json({ error: "Customer not found" });

    if (Number(customer.balance || 0) !== 0) {
      return res.status(400).json({ error: "Cannot delete customer with a non-zero balance." });
    }

    const [hasSales, hasTxns] = await Promise.all([
      Sale.exists({ customer: id }),
      Transaction.exists({ customer: id })
    ]);
    if (hasSales || hasTxns) {
      return res.status(400).json({ error: "Cannot delete customer with existing sales or payment history. Set status to inactive instead." });
    }

    await Customer.findByIdAndDelete(id);
    res.json({ success: true, message: "Customer deleted successfully" });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};