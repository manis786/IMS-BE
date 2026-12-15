import mongoose from 'mongoose';
import Category from '../models/categories.model.js';
import Product from '../models/products.model.js';
import { sendResponse } from '../libs/responseHandler.js';

export const getAllCategories = async (req, res) => {
  try {
    const categories = await Category.find().sort({ name: 1 });
    sendResponse(res, 200, true, 'Categories fetched', categories);
  } catch (error) {
    sendResponse(res, 500, false, error.message);
  }
};

export const createCategory = async (req, res) => {
  try {
    const newCategory = await Category.create(req.body);
    sendResponse(res, 201, true, 'Category created', newCategory);
  } catch (error) {
    sendResponse(res, 400, false, error.message);
  }
};
export const deleteCategory = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid category ID format');
    }

    const hasProducts = await Product.exists({ category: id });
    if (hasProducts) {
      return sendResponse(res, 400, false, 'Cannot delete category that is linked to existing products');
    }

    const deleted = await Category.findByIdAndDelete(id);
    if (!deleted) {
      return sendResponse(res, 404, false, 'Category not found');
    }

    sendResponse(res, 200, true, 'Category deleted');
  } catch (error) {
    sendResponse(res, 500, false, error.message);
  }
};