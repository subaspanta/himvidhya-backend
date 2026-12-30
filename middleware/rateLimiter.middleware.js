import rateLimit from "express-rate-limit";
import { verifyAccessToken, verifyRefreshToken } from "../config/jwt.js";

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

const API_MAX_PER_USER = 600;
const API_MAX_PER_ADDRESS = 1000;
const REFRESH_MAX_PER_USER = 30;
const REFRESH_MAX_PER_ADDRESS = 300;

// Students in one school often share an address, so requests are counted per
// user wherever the user is known, and per address only when it is not.

// Tokens are verified first; otherwise forged ones would each get their own
// allowance.
const userFromToken = (token, verify) => {
  if (!token) return null;
  try {
    return verify(token).userId ?? null;
  } catch {
    return null;
  }
};

const accessUser = (req) =>
  userFromToken(req.cookies?.accessToken, verifyAccessToken);
const refreshUser = (req) =>
  userFromToken(req.cookies?.refreshToken, verifyRefreshToken);

const keyFor = (userId, req) => (userId ? `user:${userId}` : `ip:${req.ip}`);

// For routes where `authenticate` has already run.
const byAuthenticatedUser = (req) => keyFor(req.auth?.userId, req);

// The address is part of the key, so nobody can lock out an account from
// another network. The body is not validated yet, so any type can arrive.
const byAccount = (req) => {
  const email = typeof req.body?.email === "string" ? req.body.email : "";
  return `account:${req.ip}:${email.trim().toLowerCase().slice(0, 100)}`;
};

const createLimiters = ({ skip = () => false } = {}) => {
  const limiter = ({ message, ...options }) =>
    rateLimit({
      windowMs: WINDOW_MS,
      skip,
      standardHeaders: true,
      legacyHeaders: false,
      handler: (_req, res) => {
        res.status(429).json({
          success: false,
          message,
          timestamp: new Date().toISOString(),
        });
      },
      ...options,
    });

  const authMessage =
    "Too many authentication attempts, please try again later";
  const requestMessage = "Too many requests, please try again later";

  return {
    apiLimiter: limiter({
      max: (req) => (accessUser(req) ? API_MAX_PER_USER : API_MAX_PER_ADDRESS),
      keyGenerator: (req) => keyFor(accessUser(req), req),
      message: requestMessage,
    }),

    // Caps attempts spread over many accounts. High enough for a whole school
    // to sign in at once; the account limits below stop password guessing.
    authLimiter: limiter({ max: 300, message: authMessage }),

    loginLimiter: limiter({
      max: 10,
      keyGenerator: byAccount,
      skipSuccessfulRequests: true,
      message: authMessage,
    }),

    // Counts successes too, because each code request sends an email.
    resetLimiter: limiter({
      max: 10,
      keyGenerator: byAccount,
      message: authMessage,
    }),

    passwordLimiter: limiter({
      max: 10,
      keyGenerator: byAuthenticatedUser,
      message: authMessage,
    }),

    refreshLimiter: limiter({
      max: (req) =>
        refreshUser(req) ? REFRESH_MAX_PER_USER : REFRESH_MAX_PER_ADDRESS,
      keyGenerator: (req) => keyFor(refreshUser(req), req),
      message: requestMessage,
    }),

    // D17 "write-heavy" group.
    writeLimiter: limiter({
      max: 30,
      keyGenerator: byAuthenticatedUser,
      message: "Too many changes, please try again later",
    }),

    // D17 "upload" group -- distinct from write-heavy (Engineering Standards
    // §5.4): covers every endpoint that issues a presigned upload URL.
    uploadLimiter: limiter({
      max: 20,
      keyGenerator: byAuthenticatedUser,
      message: "Too many upload requests, please try again later",
    }),
  };
};

// The integration suite drives real HTTP requests through /auth/register
// across many test files in one Jest process (--runInBand); without this,
// the shared per-process counter crosses these limits well before the
// suite finishes and produces unrelated 429s.
const skipInTest = () => process.env.NODE_ENV === "test";

export const {
  apiLimiter,
  authLimiter,
  loginLimiter,
  resetLimiter,
  passwordLimiter,
  refreshLimiter,
  writeLimiter,
  uploadLimiter,
} = createLimiters({ skip: skipInTest });

export { createLimiters };
