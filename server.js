import dotenv from "dotenv";
import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import helmet from "helmet"; // Moved to top with other imports
import cookieParser from "cookie-parser";

import connectDB from "./config/database.js";
import {
  HandleErrorWithLogger,
  HandleUnCaughtException,
  HandleUnhandledRejection,
  handleNotFound,
} from "./utils/error/index.js";
import authRoutes from "./routes/auth.route.js";
import classRoutes from "./routes/class.route.js";
import { classScopedPostRoutes, postRoutes } from "./routes/post.route.js";
import {
  postScopedCommentRoutes,
  commentRoutes,
} from "./routes/comment.route.js";
import {
  classScopedMaterialRoutes,
  materialRoutes,
} from "./routes/material.route.js";
import userRoutes from "./routes/user.route.js";
import { apiLimiter } from "./middleware/rateLimiter.middleware.js";
import { getVersionedPath } from "./config/apiVersion.js";
import { parseTrustProxy } from "./config/trustProxy.js";

dotenv.config();

const app = express();

app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY_HOPS));

app.use(helmet());
app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  }),
);
app.use(cookieParser());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ limit: "10mb", extended: true }));
app.use(apiLimiter);

function getDbStatus() {
  const state = mongoose.connection.readyState;

  if (state === 1) return "up";
  if (state === 2) return "connecting";
  return "down";
}

function healthPayload() {
  return {
    status: "ok",
    service: "lms-backend",
    version: process.env.npm_package_version || "unknown",
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    db: getDbStatus(),
  };
}

// Liveness/readiness probes for local and CI checks.
app.get("/health", (_req, res) => {
  const payload = healthPayload();
  const code = payload.db === "up" ? 200 : 503;
  res.status(code).json(payload);
});

// API Routes with versioning
const apiV1Path = getVersionedPath("v1");
app.get(`${apiV1Path}/health`, (_req, res) => {
  const payload = healthPayload();
  const code = payload.db === "up" ? 200 : 503;
  res.status(code).json(payload);
});
app.use(`${apiV1Path}/auth`, authRoutes);
app.use(`${apiV1Path}/classes`, classRoutes);
app.use(`${apiV1Path}/classes/:classId/posts`, classScopedPostRoutes);
app.use(`${apiV1Path}/posts`, postRoutes);
app.use(`${apiV1Path}/posts/:postId/comments`, postScopedCommentRoutes);
app.use(`${apiV1Path}/comments`, commentRoutes);
app.use(`${apiV1Path}/classes/:classId/materials`, classScopedMaterialRoutes);
app.use(`${apiV1Path}/materials`, materialRoutes);
app.use(`${apiV1Path}/users`, userRoutes);

// 404 handler
app.use(handleNotFound);
app.use(HandleErrorWithLogger);

process.on("uncaughtException", HandleUnCaughtException);
process.on("unhandledRejection", HandleUnhandledRejection);

const PORT = process.env.PORT || 5000;

async function startServer() {
  try {
    const requiredEnvVars = [
      "MONGODB_URI",
      "JWT_ACCESS_SECRET",
      "JWT_REFRESH_SECRET",
      "ACCESS_TOKEN_EXPIRES_IN",
      "REFRESH_TOKEN_EXPIRES_IN",
      "CLIENT_URL",
    ];

    const missingEnvVars = requiredEnvVars.filter(
      (envVar) => !process.env[envVar],
    );

    if (missingEnvVars.length > 0) {
      throw new Error(
        `Missing required environment variables: ${missingEnvVars.join(", ")}`,
      );
    }

    await connectDB();

    app.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("❌ Failed to start server:", error.message);
    process.exit(1);
  }
}

// ESM-compatible check for direct execution
const isMainModule = process.argv[1] === new URL(import.meta.url).pathname;
if (isMainModule) {
  startServer();
}

export default app;
