import mongoose from 'mongoose';
import Product from '../models/products.model.js';
import Transaction from '../models/transactions.model.js';
import Purchase from '../models/purchases.model.js';
import { sendResponse } from '../libs/responseHandler.js';

// 1. Get All Products
export const getAllProducts = async (req, res) => {
  try {
    const products = await Product.aggregate([
      {
        $lookup: {
          from: 'categories', // Tumhare MongoDB mein collection ka naam
          localField: 'category', 
          foreignField: '_id',
          as: 'categoryInfo'
        }
      },
      {
        $lookup: {
          from: 'transactions',
          localField: '_id',
          foreignField: 'product',
          as: 'stockData'
        }
      },
      {
        $project: {
          name: 1, 
          id: 1, 
          brand: { $ifNull: ["$brand", ""] },
          barcode: { $ifNull: ["$barcode", ""] },
          minStock: { $ifNull: ["$minStock", 10] },
          costPrice: 1, 
          salePrice: 1,
          category: 1,
          categoryInfo: { $arrayElemAt: ["$categoryInfo", 0] },
          status: { $ifNull: ["$status", "active"] },
          createdAt: 1,
          stock: {
            $reduce: {
              input: "$stockData",
              initialValue: 0,
              in: {
                $add: [
                  "$$value",
                  {
                    $switch: {
                      branches: [
                        {
                          case: { $in: ["$$this.type", ["PURCHASE", "RETURN", "ADJUSTMENT"]] },
                          then: { $ifNull: ["$$this.quantity", 0] }
                        },
                        {
                          case: { $in: ["$$this.type", ["SALE", "WASTAGE"]] },
                          then: { $multiply: [{ $ifNull: ["$$this.quantity", 0] }, -1] }
                        }
                      ],
                      default: 0
                    }
                  }
                ]
              }
            }
          }
        }
      }
    ]);
    sendResponse(res, 200, true, 'Products fetched successfully', products);
  } catch (error) {
    sendResponse(res, 500, false, 'Failed to fetch products', error.message);
  }
};

// 2. Create Product
export const createProduct = async (req, res) => {
  const session = await mongoose.startSession();
  session.startTransaction();

  try {
    const { id, name, brand, category, costPrice, salePrice, stock, minStock, barcode, status } = req.body;

    if (
      !name ||
      !category ||
      costPrice === undefined ||
      costPrice === null ||
      salePrice === undefined ||
      salePrice === null
    ) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: "Required fields missing" });
    }

    const numCost = Number(costPrice);
    const numSale = Number(salePrice);
    const initialStock = Number(stock) || 0;

    if (Number.isNaN(numCost) || numCost < 0 || Number.isNaN(numSale) || numSale < 0) {
      await session.abortTransaction();
      session.endSession();
      return res.status(400).json({ success: false, message: "Valid non-negative prices are required" });
    }

    const payload = {
      name,
      brand: brand || '',
      category,
      costPrice: numCost,
      salePrice: numSale,
      stock: initialStock,
      minStock: Number(minStock) || 10,
      barcode: barcode || '',
      status: status || 'active'
    };

    if (id && id.trim()) {
      payload.id = id.trim();
    }

    const [newProduct] = await Product.create([payload], { session });

    if (initialStock !== 0) {
      await Transaction.create([{
        product: newProduct._id,
        type: 'ADJUSTMENT',
        quantity: initialStock,
        price: numCost,
        totalAmount: initialStock * numCost,
        refId: newProduct.id || String(newProduct._id),
        notes: 'Opening Stock'
      }], { session });
    }

    await session.commitTransaction();
    session.endSession();

    res.status(201).json({ success: true, data: newProduct });
  } catch (error) {
    await session.abortTransaction();
    session.endSession();
    console.error("Mongoose Save Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// 3. Update Product
// Backend Controller mein
export const updateProduct = async (req, res) => {
  try {
    const { id } = req.params; // Yahan MongoDB ki '_id' aa rahi hai
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid product ID format');
    }

    const allowedFields = ['id', 'name', 'brand', 'category', 'costPrice', 'salePrice', 'minStock', 'barcode', 'status'];
    const updateData = {};
    for (const key of allowedFields) {
      if (req.body[key] !== undefined) {
        updateData[key] = req.body[key];
      }
    }

    const updated = await Product.findByIdAndUpdate(id, updateData, {
      new: true,
      runValidators: true
    });

    if (!updated) {
      return sendResponse(res, 404, false, 'Product not found');
    }
    sendResponse(res, 200, true, 'Product updated successfully', updated);
  } catch (error) {
    sendResponse(res, 400, false, 'Update failed', error.message);
  }
};

// 4. Delete Product
// Backend Controller mein
export const deleteProduct = async (req, res) => {
  try {
    const { id } = req.params; // Yeh MongoDB ki '_id' hai
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendResponse(res, 400, false, 'Invalid product ID format');
    }

    const [hasTxns, hasPurchases] = await Promise.all([
      Transaction.exists({ product: id }),
      Purchase.exists({ 'items.product': id })
    ]);
    if (hasTxns || hasPurchases) {
      return sendResponse(
        res,
        400,
        false,
        'Cannot delete product with existing transaction or purchase history. Set status to inactive instead.'
      );
    }

    const deleted = await Product.findByIdAndDelete(id); // ID se delete karein

    if (!deleted) {
      return sendResponse(res, 404, false, 'Product not found');
    }
    sendResponse(res, 200, true, 'Product deleted successfully');
  } catch (error) {
    sendResponse(res, 400, false, 'Delete failed', error.message);
  }
};