import mongoose from "mongoose";

const { Schema } = mongoose;
const options = { timestamps: true, optimisticConcurrency: true };

const roleSchema = new Schema({
  key: { type: String, required: true, unique: true },
  name: { type: String, required: true, trim: true, maxlength: 100 },
  permissions: { type: [String], default: [] },
  builtIn: { type: Boolean, default: false },
}, options);

const permissionSchema = new Schema({
  key: { type: String, required: true, unique: true },
  module: { type: String, required: true, maxlength: 80 },
  label: { type: String, required: true, maxlength: 120 },
  builtIn: { type: Boolean, default: false },
  retired: { type: Boolean, default: false },
}, options);

const overrideSchema = new Schema({
  key: { type: String, required: true },
  effect: { type: String, enum: ["allow", "deny"], required: true },
}, { _id: false });

const adminUserSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  email: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 254 },
  passwordHash: { type: String, required: true, select: false },
  role: { type: Schema.Types.ObjectId, ref: "AdminRole", required: true, index: true },
  overrides: { type: [overrideSchema], default: [] },
  active: { type: Boolean, default: true, index: true },
  primary: { type: Boolean, default: false },
  lastLogin: Date,
  sessionVersion: { type: Number, default: 0, select: false },
  resetHash: { type: String, select: false },
  resetExpiresAt: { type: Date, select: false },
}, options);
adminUserSchema.index({ primary: 1 }, { unique: true, partialFilterExpression: { primary: true } });
adminUserSchema.index({ resetHash: 1 }, { unique: true, sparse: true });

const adminSessionSchema = new Schema({
  tokenHash: { type: String, required: true, unique: true },
  user: { type: Schema.Types.ObjectId, ref: "AdminUser", required: true, index: true },
  sessionVersion: { type: Number, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });

const auditSchema = new Schema({
  actor: { type: Schema.Types.ObjectId, ref: "AdminUser" },
  actorEmail: String,
  type: { type: String, required: true },
  description: { type: String, required: true },
  module: { type: String, required: true },
  entity: String,
  ip: String,
  metadata: Schema.Types.Mixed,
}, { timestamps: { createdAt: true, updatedAt: false } });
auditSchema.index({ createdAt: -1 });
auditSchema.index({ module: 1, entity: 1, createdAt: -1 });
auditSchema.index({ actor: 1, createdAt: -1 });
auditSchema.index({ type: 1, createdAt: -1 });

const rateLimitSchema = new Schema({
  _id: String,
  count: { type: Number, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});

export const AdminRole = mongoose.model("AdminRole", roleSchema);
export const AdminPermission = mongoose.model("AdminPermission", permissionSchema);
export const AdminUser = mongoose.model("AdminUser", adminUserSchema);
export const AdminSession = mongoose.model("AdminSession", adminSessionSchema);
export const AdminAudit = mongoose.model("AdminAudit", auditSchema);
export const AdminRateLimit = mongoose.model("AdminRateLimit", rateLimitSchema);
