import express from 'express'
import {receiveCustomerPayment,paySupplierBill} from '../controllers/payments.controller.js'
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js'
const router = express.Router()

router.use(authenticate, authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'))

// Customer Payment Received Router
router.post('/receive-payment',receiveCustomerPayment)

// Supplier pay by Bill Router
router.post('/pay-supplier',paySupplierBill)

export default router