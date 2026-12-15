import { readSession } from "../services/adminSecurity.js";
import { SUPER_ADMIN } from "../services/adminPermissions.js";
import { HttpError } from "../utils/httpError.js";

export function bearerToken(req) {
  return /^Bearer ([A-Za-z0-9_-]+)$/i.exec(req.get("authorization") ?? "")?.[1];
}

export function hasPermission(admin, permission) {
  return Boolean(admin && (admin.role === SUPER_ADMIN || admin.permissions.includes(permission)));
}

export function assertPermission(admin, permission) {
  if (!hasPermission(admin, permission)) throw new HttpError(403, "You do not have permission for this action");
}

export const requireSuperAdmin = (req, _res, next) => {
  if (req.admin?.role !== SUPER_ADMIN) throw new HttpError(403, "Super Admin access is required");
  next();
};

export function requireAccess(permission, { publicRead = false } = {}) {
  return async (req, res, next) => {
    if (publicRead) {
      res.vary("Authorization");
      res.vary("x-api-key");
      if (!req.get("authorization") && !req.get("x-api-key")) return next();
    }
    res.set("Cache-Control", "private, no-store");
    req.admin ??= await readSession(bearerToken(req));
    if (!req.admin) throw new HttpError(401, "Your session has expired. Please sign in again.");
    if (permission && ![permission].flat().some((key) => hasPermission(req.admin, key))) {
      throw new HttpError(403, "You do not have permission for this action");
    }
    next();
  };
}
