import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: {
      type: String,
      required: [true, "Password is required"],
      minlength: [8, "Password must be at least 8 characters"],
    },
    role: {
      type: String,
      enum: ["student", "teacher"],
      default: "student",
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    avatar: {
      type: String,
      default: null,
    },
    refreshToken: {
      type: String,
      default: null,
    },
    resetPasswordOTP: String,
    resetPasswordOTPExpires: Date,
    resetPasswordOTPAttempts: {
      type: Number,
      default: 0,
    },
    passwordChangedAt: Date,
    roleChangedAt: Date,
  },
  { timestamps: true },
);

// Indexes
userSchema.index({ email: 1 });
userSchema.index({ role: 1 });
userSchema.index({ resetPasswordOTP: 1 });

// Hash password before saving
userSchema.pre("save", async function (next) {
  if (!this.isModified("passwordHash")) return next();

  try {
    const salt = await bcrypt.genSalt(10);
    this.passwordHash = await bcrypt.hash(this.passwordHash, salt);
    next();
  } catch (error) {
    next(error);
  }
});

// Compare entered password with stored hash
userSchema.methods.comparePassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.passwordHash);
};

// True when a JWT was issued before the last password change.
// `issuedAt` is the token's `iat` claim, in whole seconds.
userSchema.methods.isTokenStale = function (issuedAt) {
  if (!this.passwordChangedAt) return false;
  return issuedAt < Math.floor(this.passwordChangedAt.getTime() / 1000);
};

// Remove sensitive fields when serializing to JSON
userSchema.methods.toJSON = function () {
  const obj = this.toObject();
  delete obj.passwordHash;
  delete obj.refreshToken;
  delete obj.resetPasswordOTP;
  delete obj.resetPasswordOTPExpires;
  delete obj.resetPasswordOTPAttempts;
  delete obj.passwordChangedAt;
  delete obj.roleChangedAt;
  delete obj.__v;
  return obj;
};

// Virtual display name fallback
userSchema.virtual("displayName").get(function () {
  return this.name || this.email?.split("@")[0] || "User";
});

export default mongoose.models.User || mongoose.model("User", userSchema);
