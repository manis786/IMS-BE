import mongoose from 'mongoose';
import Supplier from '../models/suppliers.model.js';
import { paySupplierBill } from './payments.controller.js';

// Get All Suppliers
export const getSuppliers = async (req, res) => {
  try {
    const suppliers = await Supplier.find().sort({ createdAt: -1 });
    res.status(200).json({ success: true, data: suppliers });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add Supplier
export const addSupplier = async (req, res) => {
  try {
    const newSupplier = await Supplier.create(req.body);
    res.status(201).json({ success: true, data: newSupplier });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// Update Supplier (profile & terms — balance managed via purchases/payments only)
export const updateSupplier = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Supplier ID format" });
    }

    const allowedFields = ['name', 'contact', 'phone', 'email', 'city', 'address', 'paymentTerms', 'status'];
    const updateData = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) {
        updateData[key] = req.body[key];
      }
    }

    const updated = await Supplier.findByIdAndUpdate(id, updateData, {
      new: true,
      runValidators: true
    });
    if (!updated) return res.status(404).json({ success: false, message: "Supplier not found" });
    res.status(200).json({ success: true, data: updated });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// Add Supplier Payment (Routes through unified double-entry supplier payment flow)
export const addSupplierPayment = async (req, res) => {
  req.body = {
    ...req.body,
    supplierId: req.params.id,
    amountPaid: req.body?.amountPaid ?? req.body?.amount,
    paymentMethod: req.body?.paymentMethod ?? req.body?.method ?? 'Cash'
  };
  return paySupplierBill(req, res);
};