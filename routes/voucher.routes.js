import express from 'express';
import { createVoucher, getNextVoucherNumber, deleteVoucher } from '../controllers/voucher.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

// POST: Create new double-entry voucher and post to journals
router.post('/create', authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'), createVoucher);
router.get('/next-number/:type', getNextVoucherNumber);
router.delete('/:id', authorizeRoles('ADMIN', 'MANAGER'), deleteVoucher);
export default router;