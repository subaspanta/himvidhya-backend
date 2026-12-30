import express from "express";
import {getCurrentUser, updateCurrentUser} from "../controllers/user.controller.js";
import {authenticate} from "../middleware/auth.middleware.js";
import {writeLimiter} from "../middleware/rateLimiter.middleware.js";
import validate from "../middleware/validateRequest.middleware.js";
import {updateProfileSchema} from "../schemas/validationSchemas.js";

const router = express.Router();

router.get("/me", authenticate, getCurrentUser);
router.patch(
  "/me",
  authenticate,
  writeLimiter,
  validate(updateProfileSchema),
  updateCurrentUser,
);

export default router;
