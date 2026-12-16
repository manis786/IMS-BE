import express from 'express';
import {
  getAllEmployees,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  logEmployeeAttendance
} from '../controllers/employee.controller.js';
import { authenticate, authorizeRoles } from '../middleware/auth.middleware.js';

const router = express.Router();

router.use(authenticate);

router.get('/', authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'), getAllEmployees);
router.post('/', authorizeRoles('ADMIN', 'MANAGER'), createEmployee);
router.put('/:id', authorizeRoles('ADMIN', 'MANAGER'), updateEmployee);
router.delete('/:id', authorizeRoles('ADMIN', 'MANAGER'), deleteEmployee);
router.post('/:id/attendance', authorizeRoles('ADMIN', 'MANAGER', 'CASHIER'), logEmployeeAttendance);

export default router;