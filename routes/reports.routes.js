import express from 'express';
import { getTrialBalance } from '../controllers/reports.controller.js';
import { getProfitAndLoss } from '../controllers/getProfitAndLoss.js';
import { authenticate } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

// GET /api/reports/trial-balance
router.get('/trial-balance', getTrialBalance);
router.get('/profitAndLoss', getProfitAndLoss);

export default router;