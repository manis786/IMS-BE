import express from "express"
import { registerUser, getAllUser, verifyOTP, loginUser, resendOtp, updateUser, deleteUser } from "../controllers/users.controller.js"
import { authenticate, authorizeRoles } from "../middleware/auth.middleware.js"
import { createRateLimiter } from "../middleware/security.middleware.js"

const router = express.Router()

const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: "Too many authentication attempts. Please try again later."
})

// Public Auth Routes (rate-limited)
router.route("/register").post(authRateLimiter, registerUser)
router.route("/verify").get(authRateLimiter, verifyOTP).post(authRateLimiter, verifyOTP)
router.route("/resendOTP").post(authRateLimiter, resendOtp)
router.route("/login").post(authRateLimiter, loginUser)

// Protected User Management Routes (Admin only)
router.route("/getAllusers").get(authenticate, authorizeRoles('ADMIN'), getAllUser)
router.route("/users").get(authenticate, authorizeRoles('ADMIN'), getAllUser).post(authenticate, authorizeRoles('ADMIN'), registerUser)
router.route("/users/:id").put(authenticate, authorizeRoles('ADMIN'), updateUser).delete(authenticate, authorizeRoles('ADMIN'), deleteUser)

export default router