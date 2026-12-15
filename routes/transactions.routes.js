import express from 'express';
import { addTransaction, getTransactionsByProduct , getAllTransactions } from '../controllers/transactions.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

router.post('/', authorizeRoles('ADMIN', 'MANAGER'), addTransaction);
router.get(`/`,getAllTransactions)
router.get('/:productId', getTransactionsByProduct);

export default router;