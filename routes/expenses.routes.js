import express from 'express';
import { getAllExpenses, createExpense, deleteExpense } from '../controllers/expenses.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/', getAllExpenses);
router.post('/', authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'), createExpense);
router.delete('/:id', authorizeRoles('ADMIN', 'MANAGER'), deleteExpense);

export default router;
