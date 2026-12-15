import express from 'express';
import { getSuppliers, addSupplier, updateSupplier, addSupplierPayment } from '../controllers/suppliers.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/', getSuppliers);
router.post('/', authorizeRoles('ADMIN', 'MANAGER'), addSupplier);
router.put('/:id', authorizeRoles('ADMIN', 'MANAGER'), updateSupplier);
router.post('/:id/payment', authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'), addSupplierPayment); // Ledger entry ke liye

export default router;