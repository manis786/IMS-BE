import express from 'express';
import { 
  getAllProducts, 
  createProduct, 
  updateProduct, 
  deleteProduct 
} from '../controllers/products.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

// Route for getting all products
router.get('/', getAllProducts);

// Route for creating a new product
router.post('/', authorizeRoles('ADMIN', 'MANAGER'), createProduct);

// Route for updating an existing product by ID
// Ensure your frontend sends the request to /api/products/:id
router.put('/:id', authorizeRoles('ADMIN', 'MANAGER'), updateProduct);

// Route for deleting a product by ID
// Ensure your frontend sends the request to /api/products/:id
router.delete('/:id', authorizeRoles('ADMIN', 'MANAGER'), deleteProduct);

export default router;