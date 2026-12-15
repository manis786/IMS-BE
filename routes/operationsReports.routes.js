import express from 'express';
import {
  getDailyCashRegister,
  getSalesMargins,
  getInventoryValuation,
  getItemCardexLedger,
  getPeakHourAnalytics,
  getReturnsAndVoidsLog
} from '../controllers/operationsReports.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/daily-cash-register', getDailyCashRegister);
router.get('/sales-margins', getSalesMargins);
router.get('/inventory-valuation', getInventoryValuation);
router.get('/item-cardex', getItemCardexLedger);
router.get('/peak-hours', getPeakHourAnalytics);
router.get('/returns-voids', getReturnsAndVoidsLog);

export default router;
