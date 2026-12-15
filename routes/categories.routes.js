import express from 'express';
import { getAllCategories, createCategory, deleteCategory } from '../controllers/categories.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/', getAllCategories);
router.post('/', authorizeRoles('ADMIN', 'MANAGER'), createCategory);
router.delete('/:id', authorizeRoles('ADMIN', 'MANAGER'), deleteCategory);

export default router;