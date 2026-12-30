import { signAccessToken, signRefreshToken } from "../config/jwt.js";
import bcrypt from "bcryptjs";
import { logger } from "../logger.js";

import {
  forgetPasswordService,
  loginUserService,
  registerUserService,
  resetPasswordService,
  changePasswordService,
  verifyOTPService,
  logoutUserService,
  getCurrentUserService,
  refreshAccessTokenService,
} from "../services/auth.service.js";

import { sendOTPEmail } from "../utils/email.js";
import { createdResponse, successResponse } from "../utils/responseParser.js";
import asyncHandler from "../helpers/asyncHandler.js";

// Signs new tokens, saves the refresh-token hash and sets both cookies.
const startSession = async (res, user) => {
  const accessToken = signAccessToken({ userId: user._id, role: user.role });
  const refreshToken = signRefreshToken({ userId: user._id });

  // Store only the refresh-token hash.
  user.refreshToken = await bcrypt.hash(refreshToken, 10);
  await user.save();

  const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "strict" : "lax",
  };

  res.cookie("accessToken", accessToken, {
    ...cookieOptions,
    maxAge: 15 * 60 * 1000, // 15 minutes
    path: "/",
  });

  res.cookie("refreshToken", refreshToken, {
    ...cookieOptions,
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    path: "/api/v1/auth/refresh-token",
  });
};

const register = asyncHandler(async (req, res) => {
  const { name, email, password, role } = req.body;

  const { user } = await registerUserService({ name, email, password, role });

  await startSession(res, user);

  logger.info(`User registered: ${email} (ID: ${user._id})`);

  return createdResponse(
    res,
    { user: user.toJSON() },
    "User registered successfully",
  );
});

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const { user } = await loginUserService({ email, password });

  await startSession(res, user);

  return successResponse(res, { user: user.toJSON() }, "Login successful");
});

const logout = asyncHandler(async (req, res) => {
  // Clear cookies with the same paths used when setting them.
  const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "strict" : "lax",
  };

  res.clearCookie("accessToken", {
    ...cookieOptions,
    path: "/",
  });

  res.clearCookie("refreshToken", {
    ...cookieOptions,
    path: "/api/v1/auth/refresh-token",
  });

  const user = await logoutUserService(req.user?._id);
  if (user) {
    logger.info(`User logged out: ${user.email} (ID: ${user._id})`);
  }

  return successResponse(res, null, "Logged out successfully");
});

const forgetPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;
  const otp = await forgetPasswordService(email);
  if (otp) {
    await sendOTPEmail(email, otp);
    logger.info(`Password reset OTP sent to: ${email}`);
  } else {
    logger.warn(`Password reset requested for non-existent email: ${email}`);
  }
  return successResponse(res, null, "If email exists, OTP has been sent");
});

const verifyOTP = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;

  const result = await verifyOTPService(email, otp);

  logger.info(`OTP verified successfully for: ${email}`);

  return successResponse(
    res,
    { valid: result.valid },
    "OTP verified successfully",
  );
});

const resetPassword = asyncHandler(async (req, res) => {
  const { email, otp, password } = req.body;

  const user = await resetPasswordService(email, otp, password);

  await startSession(res, user);

  logger.info(
    `Password reset successful for user: ${user.email} (ID: ${user._id})`,
  );

  return successResponse(
    res,
    { user: user.toJSON() },
    "Password updated successfully",
  );
});

const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  const user = await changePasswordService(
    req.auth.userId,
    currentPassword,
    newPassword,
  );

  // Older tokens are now stale, so give this device a new session.
  await startSession(res, user);

  logger.info(`Password changed for user ID: ${user._id}`);

  return successResponse(res, null, "Password changed successfully");
});

const getCurrentUser = asyncHandler(async (req, res) => {
  const user = await getCurrentUserService(req.user?._id);

  logger.info(`[AUTH] getCurrentUser - userId: ${user._id}`);

  const userDTO = {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    avatar: user.avatar,
    role: user.role,
    isActive: user.isActive,
    meta: {
      isVerified: user.isVerified,
    },
  };

  return successResponse(res, userDTO, "User retrieved successfully");
});

const refreshAccessToken = asyncHandler(async (req, res) => {
  const user = await refreshAccessTokenService(req.cookies.refreshToken);

  const newAccessToken = signAccessToken({
    userId: user._id,
    role: user.role,
  });

  res.cookie("accessToken", newAccessToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "strict" : "lax",
    maxAge: 15 * 60 * 1000,
    path: "/",
  });

  return successResponse(res, null, "Access token refreshed");
});

export {
  register,
  login,
  logout,
  forgetPassword,
  verifyOTP,
  resetPassword,
  changePassword,
  getCurrentUser,
  refreshAccessToken,
};
