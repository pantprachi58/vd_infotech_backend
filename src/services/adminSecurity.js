import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { AdminAudit, AdminPermission, AdminRateLimit, AdminSession, AdminUser } from "../models/Admin.js";
import { effectivePermissions } from "./adminPermissions.js";
import { HttpError, badRequest } from "../utils/httpError.js";

const derive = promisify(scrypt);
const scryptOptions = { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const dummyHash = `scrypt$${"0".repeat(32)}$${"0".repeat(128)}`;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAILBOX = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
export const SESSION_SECONDS = 8 * 60 * 60;
export const randomToken = () => randomBytes(32).toString("base64url");
export const validToken = (value) => typeof value === "string" && TOKEN.test(value);
export const digest = (value) => createHash("sha256").update(value).digest("hex");

export function normalizedEmail(value) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length <= 254 && email.indexOf("@") <= 64 && MAILBOX.test(email) ? email : "";
}

export function validPassword(value) {
  return typeof value === "string" && Buffer.byteLength(value) <= 1024 && value.length > 0;
}

export function assertNewPassword(value) {
  if (!validPassword(value) || [...value].length < 15) throw badRequest("Use at least 15 characters and at most 1024 bytes for your password");
}

let hashing = 0;
async function passwordKey(value, salt) {
  if (hashing >= 3) throw new HttpError(429, "Too many authentication requests. Try again shortly.");
  hashing += 1;
  try {
    return await derive(value, salt, 64, scryptOptions);
  } finally {
    hashing -= 1;
  }
}

export async function hashPassword(value) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${(await passwordKey(value, salt)).toString("hex")}`;
}

export async function checkPassword(value, stored = dummyHash) {
  const [, salt, hash] = stored.split("$");
  const expected = Buffer.from(hash, "hex");
  const actual = await passwordKey(value, Buffer.from(salt, "hex"));
  return stored !== dummyHash && timingSafeEqual(actual, expected);
}

export async function permissionCatalog() {
  const entries = await AdminPermission.find({ retired: false }).select("key -_id").lean();
  return entries.map(({ key }) => key);
}

export function accountView(user, catalog) {
  const role = user.role;
  return {
    id: String(user._id), name: user.name, email: user.email, role: role.key,
    roleId: String(role._id), roleName: role.name, permissions: effectivePermissions(role, user.overrides, catalog),
    active: user.active, createdAt: user.createdAt, updatedAt: user.updatedAt, lastLogin: user.lastLogin,
  };
}

export async function beginSession(user) {
  const token = randomToken();
  await AdminSession.create({ tokenHash: digest(token), user: user._id, sessionVersion: user.sessionVersion,
    expiresAt: new Date(Date.now() + SESSION_SECONDS * 1000) });
  return token;
}

export async function readSession(token) {
  if (!validToken(token)) return null;
  const tokenHash = digest(token);
  const session = await AdminSession.findOne({ tokenHash, expiresAt: { $gt: new Date() } }).lean();
  if (!session) return null;
  const user = await AdminUser.findOne({ _id: session.user, active: true, sessionVersion: session.sessionVersion }).populate("role");
  if (!user?.role) return null;
  const catalog = await permissionCatalog();
  return { ...accountView(user, catalog), tokenHash, sessionVersion: session.sessionVersion };
}

export async function rateLimit(scope, subject, max, windowMs = 15 * 60 * 1000) {
  const bucket = Math.floor(Date.now() / windowMs);
  const _id = digest(`${scope}:${subject}:${bucket}`);
  const update = { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((bucket + 2) * windowMs) } };
  let counter;
  try {
    counter = await AdminRateLimit.findOneAndUpdate({ _id }, update, { upsert: true, new: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    counter = await AdminRateLimit.findOneAndUpdate({ _id }, update, { new: true });
  }
  return counter.count > max;
}

export function audit(req, module, type, description, { entity, metadata, actor = req.admin } = {}) {
  return AdminAudit.create({ actor: actor?.id, actorEmail: actor?.email, module, type, description,
    entity: entity == null ? undefined : String(entity), metadata, ip: req.ip });
}
