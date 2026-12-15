import { Router } from "express";
import { requireAccess, requireSuperAdmin } from "../middleware/auth.js";
import { changePassword, forgotPassword, login, logout, resetPassword, session } from "../controllers/adminAuthController.js";
import {
  auditPage, createPermission, createRole, createUser, deletePermission, listUsers, resetUser, roleManager,
  roleOptions, updateOverrides, updatePermission, updateRole, updateUser, userActivity, userById,
} from "../controllers/adminManagementController.js";
import { dashboard } from "../controllers/adminDashboardController.js";
import { verifyMailboxes } from "../utils/mailer.js";

const router = Router();
router.use((_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
router.post("/auth/login", login);
router.post("/auth/forgot-password", forgotPassword);
router.post("/auth/reset-password", resetPassword);
router.use(requireAccess());
router.get("/auth/session", session);
router.post("/auth/logout", logout);
router.post("/auth/change-password", changePassword);

router.get("/dashboard", requireAccess("dashboard.view"), dashboard);
router.get("/mail-health", requireAccess("settings.manage"), async (_req, res) => {
  res.json({ data: await verifyMailboxes() });
});
router.get("/activity", requireAccess("activity.view"), (req, res) => auditPage(req, res));
router.get("/role-options", requireAccess(["users.create", "users.assign"]), roleOptions);
router.route("/users").get(requireAccess("users.view"), listUsers).post(requireAccess("users.create"), createUser);
router.route("/users/:id")
  .get(requireAccess("users.view"), userById)
  .patch(requireAccess(["users.edit", "users.status", "users.assign"]), updateUser);
router.get("/users/:id/activity", requireAccess("users.activity"), userActivity);
router.post("/users/:id/reset", requireAccess("users.reset"), resetUser);
router.put("/users/:id/permissions", requireSuperAdmin, updateOverrides);
router.get("/roles", requireSuperAdmin, roleManager);
router.post("/roles", requireSuperAdmin, createRole);
router.put("/roles/:id", requireSuperAdmin, updateRole);
router.post("/permissions", requireSuperAdmin, createPermission);
router.route("/permissions/:key").patch(requireSuperAdmin, updatePermission).delete(requireSuperAdmin, deletePermission);

export default router;

