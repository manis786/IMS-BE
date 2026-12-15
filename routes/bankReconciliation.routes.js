import express from 'express';
import {
  getBankAccountsSummary,
  getReconciliationWorkspace,
  saveReconciliation
} from '../controllers/bankReconciliation.controller.js';

const router = express.Router();

router.get('/accounts', getBankAccountsSummary);
router.get('/workspace/:accountId', getReconciliationWorkspace);
router.post('/save', saveReconciliation);

export default router;
