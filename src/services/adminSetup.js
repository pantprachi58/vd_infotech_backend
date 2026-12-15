import { AdminPermission, AdminRateLimit, AdminRole, AdminSession, AdminUser, AdminAudit } from "../models/Admin.js";
import { builtInPermissions, defaultRoles } from "./adminPermissions.js";

export async function initializeAdmin() {
  await Promise.all([AdminPermission, AdminRole, AdminUser, AdminSession, AdminAudit, AdminRateLimit].map((model) => model.init()));
  await Promise.all([
    AdminPermission.bulkWrite(builtInPermissions.map((permission) => ({ updateOne: {
      filter: { key: permission.key }, update: { $setOnInsert: permission }, upsert: true, timestamps: false,
    } }))),
    AdminRole.bulkWrite([...defaultRoles, { key: "unassigned", name: "No access", permissions: [] }].map((role) => ({ updateOne: {
      filter: { key: role.key }, update: { $setOnInsert: { ...role, builtIn: true } }, upsert: true, timestamps: false,
    } }))),
  ]);
}
