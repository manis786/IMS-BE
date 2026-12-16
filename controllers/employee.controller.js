import mongoose from 'mongoose';
import Employee from '../models/employee.model.js';

// GET /api/employees
export const getAllEmployees = async (req, res) => {
  try {
    const employees = await Employee.find().sort({ createdAt: -1 }).lean();
    return res.status(200).json({
      success: true,
      data: employees
    });
  } catch (error) {
    console.error('Get Employees Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// POST /api/employees
export const createEmployee = async (req, res) => {
  try {
    const { name, role, department, baseSalary, phone, email, status } = req.body;

    if (!name || !String(name).trim()) {
      return res.status(400).json({ success: false, message: 'Employee name is required.' });
    }

    const numSalary = baseSalary !== undefined ? Number(baseSalary) : 45000;
    if (Number.isNaN(numSalary) || numSalary < 0) {
      return res.status(400).json({ success: false, message: 'Valid base salary is required.' });
    }

    const employee = await Employee.create({
      name: String(name).trim(),
      role: role || 'STAFF',
      department: department?.trim() || 'Karachi HQ Showroom',
      baseSalary: numSalary,
      phone: phone?.trim() || '',
      email: email?.trim() || '',
      status: status || 'Active',
      attendance: []
    });

    return res.status(201).json({
      success: true,
      message: 'Employee registered successfully!',
      data: employee
    });
  } catch (error) {
    console.error('Create Employee Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// PUT /api/employees/:id
export const updateEmployee = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid Employee ID format.' });
    }

    const updates = { ...req.body };
    if (updates.baseSalary !== undefined) {
      const numSalary = Number(updates.baseSalary);
      if (Number.isNaN(numSalary) || numSalary < 0) {
        return res.status(400).json({ success: false, message: 'Valid base salary is required.' });
      }
      updates.baseSalary = numSalary;
    }

    const updated = await Employee.findByIdAndUpdate(id, updates, {
      new: true,
      runValidators: true
    });

    if (!updated) {
      return res.status(404).json({ success: false, message: 'Employee not found.' });
    }

    return res.status(200).json({
      success: true,
      message: 'Employee updated successfully!',
      data: updated
    });
  } catch (error) {
    console.error('Update Employee Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// DELETE /api/employees/:id
export const deleteEmployee = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid Employee ID format.' });
    }

    const deleted = await Employee.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Employee not found.' });
    }

    return res.status(200).json({
      success: true,
      message: 'Employee deleted successfully!'
    });
  } catch (error) {
    console.error('Delete Employee Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// POST /api/employees/:id/attendance
export const logEmployeeAttendance = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid Employee ID format.' });
    }

    const employee = await Employee.findById(id);
    if (!employee) {
      return res.status(404).json({ success: false, message: 'Employee not found.' });
    }

    const dateStr = req.body.date || new Date().toISOString().split('T')[0];
    const status = ['Present', 'Late', 'Absent'].includes(req.body.status)
      ? req.body.status
      : 'Present';

    const defaultCheckIn = status === 'Absent' ? '-' : status === 'Late' ? '09:45 AM' : '09:00 AM';
    const defaultCheckOut = status === 'Absent' ? '-' : '06:00 PM';
    const defaultHours = status === 'Absent' ? '0 hrs' : status === 'Late' ? '8.2 hrs' : '9.0 hrs';

    const entry = {
      date: dateStr,
      status,
      checkIn: req.body.checkIn ?? defaultCheckIn,
      checkOut: req.body.checkOut ?? defaultCheckOut,
      hours: req.body.hours ?? defaultHours
    };

    const existingIdx = employee.attendance.findIndex((a) => a.date === dateStr);
    if (existingIdx >= 0) {
      employee.attendance[existingIdx] = entry;
    } else {
      employee.attendance.push(entry);
    }

    await employee.save();

    return res.status(200).json({
      success: true,
      message: 'Attendance logged successfully!',
      data: employee
    });
  } catch (error) {
    console.error('Log Attendance Error:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};