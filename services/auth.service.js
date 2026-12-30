import User from "../models/User.model.js";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import {
  AuthenticationError,
  BadRequestError,
  ConflictError,
} from "../utils/error/errors.js";
import { verifyRefreshToken } from "../config/jwt.js";

const MAX_OTP_ATTEMPTS = 5;

function hashOTP(otp) {
  return crypto.createHash("sha256").update(otp).digest("hex");
}

// Counts the attempt before comparing, so parallel guesses share one limit.
const checkOTP = async (email, otp) => {
  const user = await User.findOneAndUpdate(
    {
      email,
      resetPasswordOTP: { $type: "string" },
      resetPasswordOTPExpires: { $gt: new Date() },
      // $not also matches codes issued before this field existed.
      resetPasswordOTPAttempts: { $not: { $gte: MAX_OTP_ATTEMPTS } },
    },
    { $inc: { resetPasswordOTPAttempts: 1 } },
    { new: true },
  );

  if (!user || user.resetPasswordOTP !== hashOTP(otp)) {
    throw new AuthenticationError("Invalid or expired OTP");
  }

  return user;
};

const registerUserService = async ({ name, email, password, role }) => {
  const existingUser = await User.findOne({ email });

  if (existingUser) {
    throw new ConflictError("Email already exists");
  }

  // The User pre-save hook hashes the plaintext password.
  const user = await User.create({
    name,
    email,
    passwordHash: password,
    role,
  });

  return { user };
};
const loginUserService = async ({ email, password }) => {
  const user = await User.findOne({ email });

  if (!user) {
    throw new AuthenticationError("Invalid credentials");
  }

  const isMatch = await user.comparePassword(password);

  if (!isMatch) {
    throw new AuthenticationError("Invalid credentials");
  }

  return { user };
};

const forgetPasswordService = async (email) => {
  const user = await User.findOne({ email });
  if (!user) return null;

  // Store only a hash of the time-limited OTP.
  const otp = crypto.randomInt(100000, 1000000).toString();

  user.resetPasswordOTP = hashOTP(otp);
  user.resetPasswordOTPExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
  user.resetPasswordOTPAttempts = 0;

  await user.save();
  return otp;
};

const verifyOTPService = async (email, otp) => {
  const user = await checkOTP(email, otp);

  // Only wrong guesses use up the limit; the reset step checks the code again.
  await User.updateOne(
    { _id: user._id, resetPasswordOTP: user.resetPasswordOTP },
    { $inc: { resetPasswordOTPAttempts: -1 } },
  );

  return { valid: true, userId: user._id };
};

const resetPasswordService = async (email, otp, newPassword) => {
  const { _id, resetPasswordOTP } = await checkOTP(email, otp);

  // Consume the code first, so it can change the password only once.
  const user = await User.findOneAndUpdate(
    { _id, resetPasswordOTP },
    {
      $unset: { resetPasswordOTP: 1, resetPasswordOTPExpires: 1 },
      $set: { resetPasswordOTPAttempts: 0 },
    },
    { new: true },
  );

  if (!user) throw new AuthenticationError("Invalid or expired OTP");

  user.passwordHash = newPassword;
  user.passwordChangedAt = new Date();

  await user.save();

  return user;
};

const changePasswordService = async (userId, currentPassword, newPassword) => {
  const user = await User.findById(userId);
  if (!user) throw new AuthenticationError("User not found");

  // 400, not 401: the session is valid, only the submitted password is wrong.
  if (!(await user.comparePassword(currentPassword))) {
    throw new BadRequestError("Current password is incorrect");
  }

  user.passwordHash = newPassword;
  user.passwordChangedAt = new Date();
  // A reset code requested earlier must not undo this change.
  user.resetPasswordOTP = undefined;
  user.resetPasswordOTPExpires = undefined;

  await user.save();

  return user;
};

const logoutUserService = async (userId) => {
  if (!userId) return null;

  const user = await User.findById(userId);
  if (!user) return null;

  user.refreshToken = null;
  await user.save();

  return user;
};

const getCurrentUserService = async (userId) => {
  if (!userId) throw new AuthenticationError("Unauthorized");

  const user = await User.findById(userId).select(
    "_id name email avatar role isVerified isActive",
  );

  if (!user) throw new AuthenticationError("User not found");

  return user;
};

const refreshAccessTokenService = async (token) => {
  if (!token) throw new AuthenticationError("Refresh token missing");

  let payload;
  try {
    payload = verifyRefreshToken(token);
  } catch {
    throw new AuthenticationError("Refresh token expired or invalid");
  }

  // JWT validity is not enough; the token must still match the stored hash.
  const user = await User.findById(payload.userId);
  if (!user || !user.refreshToken || user.isTokenStale(payload.iat)) {
    throw new AuthenticationError("Invalid refresh token");
  }

  const isMatch = await bcrypt.compare(token, user.refreshToken);
  if (!isMatch) {
    throw new AuthenticationError("Invalid refresh token");
  }

  return user;
};

export {
  registerUserService,
  loginUserService,
  forgetPasswordService,
  verifyOTPService,
  resetPasswordService,
  changePasswordService,
  logoutUserService,
  getCurrentUserService,
  refreshAccessTokenService,
};
