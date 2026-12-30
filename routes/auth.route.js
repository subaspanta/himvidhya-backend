import express from "express";

import {
  register,
  login,
  logout,
  forgetPassword,
  verifyOTP,
  resetPassword,
  changePassword,
  getCurrentUser,
  refreshAccessToken,
} from "../controllers/auth.controller.js";

import {authenticate} from "../middleware/auth.middleware.js";
import {
  authLimiter,
  loginLimiter,
  passwordLimiter,
  refreshLimiter,
  resetLimiter,
} from "../middleware/rateLimiter.middleware.js";
import validate from "../middleware/validateRequest.middleware.js";

import {
  registerSchema,
  loginSchema,
  forgetPasswordSchema,
  verifyOTPSchema,
  resetPasswordSchema,
  changePasswordSchema,
} from "../schemas/validationSchemas.js";

const router = express.Router();

router.post("/register", authLimiter, validate(registerSchema), register);
router.post("/login", authLimiter, loginLimiter, validate(loginSchema), login);
router.post("/refresh-token", refreshLimiter, refreshAccessToken);
router.post("/logout", authenticate, logout);
router.post(
  "/forget-password",
  authLimiter,
  resetLimiter,
  validate(forgetPasswordSchema),
  forgetPassword,
);
router.post(
  "/verify-otp",
  authLimiter,
  resetLimiter,
  validate(verifyOTPSchema),
  verifyOTP,
);
router.post(
  "/reset-password",
  authLimiter,
  resetLimiter,
  validate(resetPasswordSchema),
  resetPassword,
);

router.post(
  "/change-password",
  authenticate,
  passwordLimiter,
  validate(changePasswordSchema),
  changePassword,
);

router.get("/me", authenticate, getCurrentUser);

export default router;
