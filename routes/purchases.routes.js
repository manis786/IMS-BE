import express from 'express';
import { addPurchase, receivePurchase ,getPurchases, updatePurchaseStatus } from '../controllers/purchases.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();
router.use(authenticate);
router.get(`/`,getPurchases)
router.post('/', authorizeRoles('ADMIN', 'MANAGER'), addPurchase);
router.patch('/receive/:id', authorizeRoles('ADMIN', 'MANAGER'), receivePurchase);
router.patch('/:id/receive', authorizeRoles('ADMIN', 'MANAGER'), receivePurchase);
router.put('/:id', authorizeRoles('ADMIN', 'MANAGER'), updatePurchaseStatus);

export default router;