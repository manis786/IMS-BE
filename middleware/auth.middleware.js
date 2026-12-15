import jwt from 'jsonwebtoken';
import configs from '../config/config.js';
import Users from '../models/users.models.js';

/**
 * Verifies the Bearer JWT token and attaches the active user to req.user.
 */
export const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required. Missing Bearer token.'
      });
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Authentication token is empty.'
      });
    }

    if (!configs.JWT_SECRET) {
      return res.status(500).json({
        success: false,
        message: 'Server authentication configuration error.'
      });
    }

    const decoded = jwt.verify(token, configs.JWT_SECRET);
    const user = await Users.findById(decoded.id).select('-password -otp').lean();

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Authenticated user no longer exists.'
      });
    }

    if (!user.isActive) {
      return res.status(403).json({
        success: false,
        message: 'Account is deactivated. Please contact admin.'
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired authentication token.'
    });
  }
};

/**
 * Restricts route access to users whose role is in allowedRoles.
 */
export const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.'
      });
    }

    const userRole = String(req.user.role || '').toUpperCase();
    const normalizedAllowed = allowedRoles.map((r) => String(r).toUpperCase());

    if (!normalizedAllowed.includes(userRole)) {
      return res.status(403).json({
        success: false,
        message: `Access denied. Required role: ${normalizedAllowed.join(' or ')}.`
      });
    }

    return next();
  };
};
