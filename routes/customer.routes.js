import express from 'express';
import { createCustomer, getCustomers, updateCustomer, deleteCustomer } from '../controllers/customer.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

router.post('/', authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'), createCustomer);
router.get('/', getCustomers);
router.put('/:id', authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'), updateCustomer);
router.delete('/:id', authorizeRoles('ADMIN', 'MANAGER'), deleteCustomer);

export default router;