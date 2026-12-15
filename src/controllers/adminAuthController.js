import { AdminSession, AdminUser } from "../models/Admin.js";
import { env } from "../config/env.js";
import { getMailbox } from "../config/mailboxes.js";
import { sendMail } from "../utils/mailer.js";
import { HttpError, badRequest } from "../utils/httpError.js";
import {
  accountView, assertNewPassword, audit, beginSession, checkPassword, digest, hashPassword,
  normalizedEmail, permissionCatalog, randomToken, rateLimit, SESSION_SECONDS, validPassword, validToken,
} from "../services/adminSecurity.js";

const RESET_MS = 30 * 60 * 1000;
const resetFields = { resetHash: 1, resetExpiresAt: 1 };

export function resetSite() {
  let url;
  try {
    url = new URL(env.adminSiteUrl);
  } catch {
    throw new HttpError(503, "Account recovery is not configured");
  }
  if (url.username || url.password || !["https:", "http:"].includes(url.protocol) ||
      (env.isProduction && url.protocol !== "https:") || !getMailbox("admin").configured) {
    throw new HttpError(503, "Account recovery is not configured");
  }
  return url.origin;
}

export async function sendReset(user, site, { invalidateSessions = false } = {}) {
  const token = randomToken();
  const resetHash = digest(token);
  const updated = await AdminUser.updateOne({
    _id: user._id, active: true, email: user.email, __v: user.__v,
  }, {
    $set: { resetHash, resetExpiresAt: new Date(Date.now() + RESET_MS) },
    $inc: { __v: 1, ...(invalidateSessions && { sessionVersion: 1 }) },
  });
  if (!updated.matchedCount) return false;
  const url = new URL("/admin/reset-password", site);
  url.hash = token;
  try {
    await sendMail("admin", {
      to: user.email, subject: "Reset your VD Infotech admin password",
      text: `Open ${url} to set your admin password. This link expires in 30 minutes and can be used once. If you did not request a reset, you can ignore this email.`,
    });
  } catch {
    await AdminUser.updateOne({ _id: user._id, resetHash }, { $unset: resetFields, $inc: { __v: 1 } });
    throw new HttpError(502, "The password reset email could not be sent");
  }
  return true;
}

export async function login(req, res) {
  const email = normalizedEmail(req.body?.email);
  const password = req.body?.password;
  if (await rateLimit("login-ip", req.ip, 150) || (email && await rateLimit("login-account", email, 8))) {
    await audit(req, "authentication", "login_limited", "Login attempt rate limited", { actor: { email } });
    throw new HttpError(429, "Too many attempts. Try again in a few minutes.");
  }

  const user = email && await AdminUser.findOne({ email }).select("+passwordHash +sessionVersion").populate("role");
  const verified = validPassword(password) && await checkPassword(password, user?.passwordHash);
  const lastLogin = new Date();
  const updated = verified && user?.active && user.role && await AdminUser.updateOne(
    { _id: user._id, active: true, sessionVersion: user.sessionVersion },
    { $max: { lastLogin } }, { timestamps: false }
  );
  if (!updated?.matchedCount) {
    await audit(req, "authentication", "login_failed", "Sign-in failed", { actor: { id: user?._id, email } });
    throw new HttpError(401, "Incorrect email or password");
  }

  user.lastLogin = lastLogin;
  const account = accountView(user, await permissionCatalog());
  await audit(req, "authentication", "login_succeeded", "Signed in", { actor: account });
  const token = await beginSession(user);
  res.json({ data: account, token, maxAge: SESSION_SECONDS });
}

export function session(req, res) {
  const { tokenHash, sessionVersion, ...account } = req.admin;
  res.json({ data: account });
}

export async function logout(req, res) {
  await AdminSession.deleteOne({ tokenHash: req.admin.tokenHash });
  await audit(req, "authentication", "logout", "Signed out");
  res.status(204).end();
}

export async function forgotPassword(req, res) {
  const site = resetSite();
  const email = normalizedEmail(req.body?.email);
  if (!email) throw badRequest("Enter a valid email address");
  if (await rateLimit("forgot-ip", req.ip, 60)) throw new HttpError(429, "Too many requests. Try again later.");
  const limited = await rateLimit("forgot-account", email, 3);
  res.status(202).json({ message: "If your account is active, you will receive password reset instructions." });
  if (limited) return;
  // SMTP and account lookup run after the same response for every valid address.
  try {
    const user = await AdminUser.findOne({ email, active: true });
    if (user && await sendReset(user, site)) {
      await audit(req, "authentication", "reset_requested", "Password reset requested", { actor: { id: user._id, email } });
    }
  } catch {
    console.error("Admin password recovery delivery or audit failed");
  }
}

export async function resetPassword(req, res) {
  const { token, password } = req.body ?? {};
  if (await rateLimit("reset-ip", req.ip, 60)) throw new HttpError(429, "Too many requests. Try again later.");
  if (!validToken(token)) throw badRequest("This reset link is invalid or expired");
  assertNewPassword(password);
  const resetHash = digest(token);
  const filter = { active: true, resetHash, resetExpiresAt: { $gt: new Date() } };
  if (!await AdminUser.exists(filter)) throw badRequest("This reset link is invalid or expired");
  const passwordHash = await hashPassword(password);
  const user = await AdminUser.findOneAndUpdate({ ...filter, resetExpiresAt: { $gt: new Date() } }, {
    $set: { passwordHash }, $unset: resetFields, $inc: { sessionVersion: 1, __v: 1 },
  });
  if (!user) throw badRequest("This reset link is invalid or expired");
  await audit(req, "authentication", "password_reset", "Password reset completed", { actor: { id: user._id, email: user.email } });
  res.status(204).end();
}

export async function changePassword(req, res) {
  const { currentPassword, password } = req.body ?? {};
  assertNewPassword(password);
  if (await rateLimit("change-password", req.admin.id, 8)) throw new HttpError(429, "Too many requests. Try again later.");
  const user = await AdminUser.findOne({ _id: req.admin.id, active: true, sessionVersion: req.admin.sessionVersion }).select("+passwordHash");
  if (!user || !validPassword(currentPassword) || !await checkPassword(currentPassword, user.passwordHash)) {
    throw badRequest("Current password is incorrect");
  }
  const passwordHash = await hashPassword(password);
  const result = await AdminUser.updateOne({ _id: user._id, active: true, sessionVersion: req.admin.sessionVersion }, {
    $set: { passwordHash }, $unset: resetFields, $inc: { sessionVersion: 1, __v: 1 },
  });
  if (!result.matchedCount) throw new HttpError(409, "Your account changed. Sign in and try again.");
  await audit(req, "authentication", "password_changed", "Changed own password");
  res.status(204).end();
}

