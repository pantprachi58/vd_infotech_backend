import { AdminAudit, AdminUser } from "../models/Admin.js";
import { Package } from "../models/Package.js";
import { Payment } from "../models/Payment.js";
import { hasPermission } from "../middleware/auth.js";
import { blogStatistics } from "./statsController.js";
import { paymentSummary } from "./paymentController.js";

async function users() {
  const [counts, recent] = await Promise.all([
    AdminUser.aggregate([{ $group: { _id: "$active", count: { $sum: 1 } } }]),
    AdminUser.find().sort({ createdAt: -1 }).limit(5).select("name email active createdAt lastLogin").lean(),
  ]);
  const active = counts.find((row) => row._id === true)?.count ?? 0;
  const inactive = counts.find((row) => row._id === false)?.count ?? 0;
  return { total: active + inactive, active, inactive, recent };
}

async function loginStats() {
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const rows = await AdminAudit.aggregate([
    { $match: { type: { $in: ["login_succeeded", "login_failed", "login_limited"] }, createdAt: { $gte: since } } },
    { $group: { _id: "$type", count: { $sum: 1 } } },
  ]);
  return Object.fromEntries(rows.map(({ _id, count }) => [_id, count]));
}

async function packages() {
  const [counts, recent] = await Promise.all([
    Package.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    Package.find().sort({ updatedAt: -1 }).limit(5).select("slug name status updatedAt"),
  ]);
  return { counts: Object.fromEntries(counts.map(({ _id, count }) => [_id, count])), recent };
}

async function payments() {
  const [summary, counts, recent] = await Promise.all([
    paymentSummary(),
    Payment.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
    Payment.find().sort({ createdAt: -1 }).limit(5)
      .select("order subscription amount currency status createdAt paidAt")
      .populate("order", "number item.packageName").populate("subscription", "item.packageName"),
  ]);
  return { ...summary, counts: Object.fromEntries(counts.map(({ _id, count }) => [_id, count])), recent };
}

export async function dashboard(req, res) {
  const widgets = [
    ["users", "users.view", users],
    ["logins", "activity.view", loginStats],
    ["blogs", "blogs.view", () => blogStatistics({ includeCategories: hasPermission(req.admin, "categories.manage") })],
    ["packages", "packages.view", packages],
    ["payments", "payments.view", payments],
    ["activity", "activity.view", () => AdminAudit.find().sort({ createdAt: -1 }).limit(8)
      .select("actorEmail type module description createdAt").lean()],
  ];
  const entries = await Promise.all(widgets.filter(([, permission]) => hasPermission(req.admin, permission))
    .map(async ([key, , query]) => [key, await query()]));
  res.json({ data: Object.fromEntries(entries) });
}

