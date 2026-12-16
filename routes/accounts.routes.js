import express from 'express';
import {
  getChartOfAccounts,
  createAccount,
  updateAccount,
  seedSystemAccounts,
  getParentGroups,
  deleteAccount,
  getPostingAccounts
} from '../controllers/accounts.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

// 1. GET: Saare accounts (Tree View)
router.get('/', getChartOfAccounts);

// 2. POST: Naya Account Add karna
router.post('/add', authorizeRoles('ADMIN', 'MANAGER'), createAccount);

// 3. PUT: Existing Account ko Edit karna
router.put('/update/:id', authorizeRoles('ADMIN', 'MANAGER'), updateAccount);

// Delete Account
router.delete('/delete/:id', authorizeRoles('ADMIN', 'MANAGER'), deleteAccount);

// Parent Group Accounts Route
router.get('/parent-groups', getParentGroups);

// Seed System Accounts
router.post('/seed', authorizeRoles('ADMIN'), seedSystemAccounts);

// Posting Accounts (Level 4 Leaf Accounts)
router.get('/posting-accounts', getPostingAccounts);

export default router;