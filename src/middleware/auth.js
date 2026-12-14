import { timingSafeEqual } from "node:crypto";
import { env } from "../config/env.js";
import { HttpError } from "../utils/httpError.js";

function matches(given, expected) {
  const a = Buffer.from(String(given));
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Only the server-side API key determines the role. A client-supplied role
// header or request body cannot grant additional permissions.
const permissions = {
  super_admin: ["posts", "postImages", "categories"],
  admin: ["packages", "payments"],
};

export function requireAccess(section, { publicRead = false } = {}) {
  return (req, res, next) => {
    // A public listing and its authenticated version share the same URL.
    if (publicRead) res.vary("x-api-key");
    const key = req.get("x-api-key");
    if (publicRead && !key && (req.method === "GET" || req.method === "HEAD")) return next();

    res.set("Cache-Control", "private, no-store");
    const { adminApiKey, superAdminApiKey } = env;
    if (!adminApiKey || !superAdminApiKey || adminApiKey === superAdminApiKey) {
      return next(new HttpError(503, "Admin API keys are not configured correctly"));
    }

    const role = matches(key ?? "", superAdminApiKey) ? "super_admin" : matches(key ?? "", adminApiKey) ? "admin" : null;
    if (!role) return next(new HttpError(401, "Missing or invalid x-api-key header"));
    if (!permissions[role].includes(section)) return next(new HttpError(403, "Forbidden"));

    req.adminRole = role;
    next();
  };
}
