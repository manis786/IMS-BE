import express from 'express';
import { getDashboardSummary } from '../controllers/dashboard.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';

const router = express.Router();

// Dashboard summary ka route
router.get('/summary', authenticate, getDashboardSummary);

export default router;