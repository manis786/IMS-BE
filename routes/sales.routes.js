import express from 'express';
import { createSale, getAllSales, updateSaleStatus,getUnpaidSalesByCustomer, deleteSale } from '../controllers/sales.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

// Sales create karne ka route
router.post('/', authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'), createSale);
router.get('/',getAllSales)
router.put('/:id', authorizeRoles('ADMIN', 'MANAGER'), updateSaleStatus)
router.get('/unpaid/:customerId', getUnpaidSalesByCustomer)
router.delete('/:id', authorizeRoles('ADMIN', 'MANAGER'), deleteSale);


export default router;