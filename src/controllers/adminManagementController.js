import mongoose from "mongoose";
import { AdminAudit, AdminPermission, AdminRole, AdminUser } from "../models/Admin.js";
import { canManageAccount, rootOnlyPermissions, SUPER_ADMIN } from "../services/adminPermissions.js";
import { accountView, assertNewPassword, audit, hashPassword, normalizedEmail, permissionCatalog, randomToken } from "../services/adminSecurity.js";
import { assertPermission, hasPermission } from "../middleware/auth.js";
import { HttpError, badRequest, notFound } from "../utils/httpError.js";
import { resetSite, sendReset } from "./adminAuthController.js";

const UNASSIGNED = "unassigned";
const permissionKey = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/;
const roleKey = /^[a-z][a-z0-9_-]{1,59}$/;
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const objectId = (id) => typeof id === "string" && mongoose.isObjectIdOrHexString(id);

function textField(value, name, max) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw badRequest(`Enter a valid ${name}`);
  return value.trim();
}
function emailField(value) {
  const email = normalizedEmail(value);
  if (!email) throw badRequest("Enter a valid email address");
  return email;
}
function jsonBody(req) {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw badRequest("Provide a JSON object");
  return req.body;
}
function pageValues(query) {
  return {
    page: Math.min(10000, Math.max(1, Number.parseInt(query.page, 10) || 1)),
    limit: Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 25)),
  };
}

async function getUser(id) {
  if (!objectId(id)) throw notFound("User not found");
  const user = await AdminUser.findById(id).select("+sessionVersion +resetHash +resetExpiresAt").populate("role");
  if (!user?.role) throw notFound("User not found");
  return user;
}

async function getRole(id) {
  if (!objectId(id)) throw badRequest("Select a valid role");
  const role = await AdminRole.findById(id);
  if (!role) throw notFound("Role not found");
  return role;
}

function assertTarget(req, role, overrides, catalog) {
  if (!canManageAccount(req.admin, role, overrides, catalog)) throw new HttpError(403, "This account or role requires Super Admin access");
}

function userDetails(req, user, catalog) {
  const data = accountView(user, catalog);
  const manageable = canManageAccount(req.admin, user.role, user.overrides, catalog);
  return {
    ...data, manageable, primary: user.primary,
    ...(req.admin.role === SUPER_ADMIN && {
      overrides: user.overrides.filter(({ key }) => catalog.includes(key)),
      inherited: user.role.permissions.filter((key) => catalog.includes(key)),
    }),
  };
}

async function listRolesFor(req, catalog) {
  const roles = await AdminRole.find().sort({ name: 1 }).lean();
  return roles.filter((role) => canManageAccount(req.admin, role, [], catalog)).map((role) => ({
    id: String(role._id), key: role.key, name: role.name, immutable: [SUPER_ADMIN, UNASSIGNED].includes(role.key),
    ...(req.admin.role === SUPER_ADMIN && { permissions: role.permissions.filter((key) => catalog.includes(key)) }),
  }));
}

export async function roleOptions(req, res) {
  res.json({ data: await listRolesFor(req, await permissionCatalog()) });
}

export async function listUsers(req, res) {
  const { page, limit } = pageValues(req.query);
  const filter = {};
  if (["active", "inactive"].includes(req.query.status)) filter.active = req.query.status === "active";
  if (typeof req.query.q === "string" && req.query.q.trim()) {
    const search = new RegExp(escaped(req.query.q.trim().slice(0, 100)), "i");
    filter.$or = [{ name: search }, { email: search }];
  }
  const [users, total, catalog] = await Promise.all([
    AdminUser.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).populate("role"),
    AdminUser.countDocuments(filter), permissionCatalog(),
  ]);
  res.json({ data: users.map((user) => userDetails(req, user, catalog)), meta: { page, limit, total } });
}

export async function userById(req, res) {
  const [user, catalog] = await Promise.all([getUser(req.params.id), permissionCatalog()]);
  res.json({ data: userDetails(req, user, catalog) });
}

export async function createUser(req, res) {
  const body = jsonBody(req);
  const name = textField(body.name, "name", 120);
  const email = emailField(body.email);
  const role = body.roleId ? await getRole(body.roleId) : await AdminRole.findOne({ key: UNASSIGNED });
  const catalog = await permissionCatalog();
  if (body.roleId && role.key !== UNASSIGNED) assertPermission(req.admin, "users.assign");
  assertTarget(req, role, [], catalog);
  const initialPassword = req.admin.role === SUPER_ADMIN ? body.password : undefined;
  if (initialPassword !== undefined) assertNewPassword(initialPassword);
  const site = initialPassword === undefined ? resetSite() : null;
  const passwordHash = await hashPassword(initialPassword ?? randomToken());
  const user = await AdminUser.create({ name, email, passwordHash, role: role._id });
  user.role = role;
  await audit(req, "users", "user_created", "Created administrative user", { entity: user._id, metadata: { role: role.key, email } });
  let invitationSent = false;
  if (site) {
    try {
      invitationSent = await sendReset(user, site);
    } catch {
      invitationSent = false;
    }
    await audit(req, "users", invitationSent ? "invitation_sent" : "invitation_failed",
      invitationSent ? "Sent account invitation" : "Account created but invitation delivery failed", { entity: user._id });
  }
  res.status(201).json({ data: userDetails(req, user, catalog), invitationSent, invitationRequested: Boolean(site) });
}

export async function updateUser(req, res) {
  const [user, catalog] = await Promise.all([getUser(req.params.id), permissionCatalog()]);
  assertTarget(req, user.role, user.overrides, catalog);
  const body = jsonBody(req);
  const previousRole = user.role.key;
  const self = req.admin.id === String(user._id);
  if (body.name !== undefined || body.email !== undefined) {
    assertPermission(req.admin, "users.edit");
    if (body.name !== undefined) user.name = textField(body.name, "name", 120);
    if (body.email !== undefined) user.email = emailField(body.email);
  }
  if (body.active !== undefined) {
    assertPermission(req.admin, "users.status");
    if (typeof body.active !== "boolean") throw badRequest("Account status must be active or inactive");
    if (body.active !== user.active && (user.primary || self)) throw new HttpError(403, "This account's status cannot be changed here");
    user.active = body.active;
  }
  if (body.roleId !== undefined) {
    assertPermission(req.admin, "users.assign");
    const role = await getRole(body.roleId);
    if (role.key !== previousRole) {
      if (user.primary || self) throw new HttpError(403, "This account's role cannot be changed here");
      assertTarget(req, role, user.overrides, catalog);
      user.role = role;
    }
  }
  const fields = ["name", "email", "active", "role"].filter((field) => user.isModified(field));
  if (fields.some((field) => ["email", "active"].includes(field))) {
    user.sessionVersion += 1;
    user.resetHash = undefined;
    user.resetExpiresAt = undefined;
  }
  if (fields.length) {
    await user.save();
    await audit(req, "users", "user_updated", "Updated administrative user", { entity: user._id, metadata: { fields, email: user.email, active: user.active } });
    if (fields.includes("role")) await audit(req, "users", "role_assigned", "Changed assigned role", { entity: user._id, metadata: { from: previousRole, to: user.role.key } });
  }
  res.json({ data: hasPermission(req.admin, "users.view") ? userDetails(req, user, catalog) : { id: String(user._id) } });
}

export async function updateOverrides(req, res) {
  const [user, catalog] = await Promise.all([getUser(req.params.id), permissionCatalog()]);
  if (user.role.key === SUPER_ADMIN) throw badRequest("Super Admin always has full access");
  const { overrides } = jsonBody(req);
  if (!Array.isArray(overrides) || overrides.length > catalog.length) throw badRequest("Provide a list of permission overrides");
  const keys = overrides.map((entry) => entry?.key);
  if (new Set(keys).size !== keys.length || overrides.some((entry) =>
    !catalog.includes(entry?.key) || rootOnlyPermissions.has(entry.key) || !["allow", "deny"].includes(entry.effect)
  )) throw badRequest("Each override must name a unique assignable permission and allow or deny it");
  const previous = user.overrides.map(({ key, effect }) => ({ key, effect }));
  user.overrides = overrides.map(({ key, effect }) => ({ key, effect }));
  await user.save();
  await audit(req, "users", "permissions_changed", "Changed individual permissions", { entity: user._id, metadata: { previous, overrides: user.overrides } });
  res.json({ data: userDetails(req, user, catalog) });
}

export async function resetUser(req, res) {
  const [user, catalog] = await Promise.all([getUser(req.params.id), permissionCatalog()]);
  assertTarget(req, user.role, user.overrides, catalog);
  if (!user.active) throw badRequest("Activate this account before sending a reset email");
  const site = resetSite();
  await audit(req, "users", "access_reset_requested", "Requested administrative access reset", { entity: user._id });
  if (!await sendReset(user, site, { invalidateSessions: true })) throw new HttpError(409, "The account changed. Reload it and try again.");
  await audit(req, "users", "access_reset", "Revoked sessions and sent a password reset email", { entity: user._id });
  res.status(204).end();
}

export async function roleManager(req, res) {
  const definitions = await AdminPermission.find({ retired: false }).sort({ module: 1, key: 1 }).lean();
  const roles = await listRolesFor(req, definitions.map(({ key }) => key));
  res.json({ data: { roles, definitions: definitions.map(({ key, label, module, builtIn }) => ({
    key, label, module, builtIn, assignable: !rootOnlyPermissions.has(key),
  })) } });
}

async function roleFields(body) {
  const name = textField(body.name, "role name", 100);
  const catalog = await permissionCatalog();
  if (!Array.isArray(body.permissions) || body.permissions.some((key) => !catalog.includes(key) || rootOnlyPermissions.has(key))) {
    throw badRequest("Select valid assignable permissions");
  }
  return { name, permissions: [...new Set(body.permissions)] };
}

export async function createRole(req, res) {
  const body = jsonBody(req);
  if (typeof body.key !== "string" || !roleKey.test(body.key)) throw badRequest("Role key must use lowercase letters, numbers, underscores or hyphens");
  const role = await AdminRole.create({ key: body.key, ...await roleFields(body) });
  await audit(req, "roles", "role_created", "Created role", { entity: role._id, metadata: { role: role.key, permissions: role.permissions } });
  res.status(201).json({ data: { id: String(role._id), key: role.key, name: role.name, permissions: role.permissions } });
}

export async function updateRole(req, res) {
  const role = await getRole(req.params.id);
  if ([SUPER_ADMIN, UNASSIGNED].includes(role.key)) throw badRequest("This role is managed by the system");
  const previous = [...role.permissions];
  role.set(await roleFields(jsonBody(req)));
  await role.save();
  await audit(req, "roles", "role_updated", "Updated role defaults", { entity: role._id, metadata: { role: role.key, previous, permissions: role.permissions } });
  res.json({ data: { id: String(role._id), key: role.key, name: role.name, permissions: role.permissions } });
}

function permissionFields(body) {
  return { module: textField(body.module, "module", 80), label: textField(body.label, "label", 120) };
}

export async function createPermission(req, res) {
  const body = jsonBody(req);
  if (typeof body.key !== "string" || body.key.length > 100 || !/^custom\./.test(body.key) || !permissionKey.test(body.key)) {
    throw badRequest("Use a permission key beginning with custom. followed by lowercase letters, numbers, underscores, hyphens or dots");
  }
  const permission = await AdminPermission.create({ key: body.key, ...permissionFields(body) });
  await audit(req, "roles", "permission_created", "Created permission definition", { entity: permission.key });
  res.status(201).json({ data: { key: permission.key } });
}

export async function updatePermission(req, res) {
  const permission = await AdminPermission.findOne({ key: req.params.key, retired: false });
  if (!permission) throw notFound("Permission definition not found");
  permission.set(permissionFields(jsonBody(req)));
  await permission.save();
  await audit(req, "roles", "permission_updated", "Updated permission definition", { entity: permission.key });
  res.status(204).end();
}

export async function deletePermission(req, res) {
  const permission = await AdminPermission.findOne({ key: req.params.key, retired: false });
  if (!permission) throw notFound("Permission definition not found");
  if (permission.builtIn) throw badRequest("Required application permissions cannot be deleted");
  permission.retired = true;
  await permission.save();
  await audit(req, "roles", "permission_deleted", "Deleted custom permission definition", { entity: permission.key });
  res.status(204).end();
}

function auditFilters(query) {
  const filters = {};
  for (const key of ["module", "type", "entity"]) {
    if (typeof query[key] === "string" && query[key]) filters[key] = query[key].slice(0, 120);
  }
  if (query.actor) {
    if (!objectId(query.actor)) throw badRequest("Invalid activity actor");
    filters.actor = query.actor;
  }
  for (const [key, op] of [["from", "$gte"], ["to", "$lt"]]) {
    if (query[key] === undefined) continue;
    if (typeof query[key] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(query[key])) throw badRequest("Use a calendar date for activity filters");
    const date = new Date(query[key]);
    if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== query[key]) throw badRequest("Invalid activity date");
    if (key === "to") date.setUTCDate(date.getUTCDate() + 1);
    (filters.createdAt ??= {})[op] = date;
  }
  if (typeof query.q === "string" && query.q.trim()) {
    const search = new RegExp(escaped(query.q.trim().slice(0, 120)), "i");
    filters.$or = [{ description: search }, { actorEmail: search }, { entity: search }, { type: search }];
  }
  return filters;
}

export async function auditPage(req, res, scope = {}) {
  const { page, limit } = pageValues(req.query);
  const filter = { $and: [auditFilters(req.query), scope] };
  const [logs, total] = await Promise.all([
    AdminAudit.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    AdminAudit.countDocuments(filter),
  ]);
  res.json({ data: logs, meta: { page, limit, total } });
}

export async function userActivity(req, res) {
  const user = await getUser(req.params.id);
  return auditPage(req, res, { $or: [{ actor: user._id }, { module: "users", entity: String(user._id) }] });
}
