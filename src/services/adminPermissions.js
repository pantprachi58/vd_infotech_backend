export const SUPER_ADMIN = "super_admin";

export const permissionGroups = {
  Dashboard: { "dashboard.view": "View dashboard" },
  "User management": {
    "users.view": "View administrative users", "users.create": "Create users", "users.edit": "Edit user details",
    "users.status": "Activate or deactivate users", "users.assign": "Assign operational roles",
    "users.reset": "Reset user access", "users.activity": "View user activity and login history",
    "users.customize": "Manage individual permissions (Super Admin)",
  },
  "Role and permission management": { "roles.manage": "Manage roles and permission definitions (Super Admin)" },
  "Blog management": {
    "blogs.view": "View blogs", "blogs.create": "Create blogs", "blogs.edit": "Edit blogs", "blogs.delete": "Delete blogs",
    "blogs.draft": "Save as draft", "blogs.review": "Submit for review", "blogs.approve": "Approve blogs",
    "blogs.publish": "Publish or unpublish blogs", "blogs.history": "View blog history",
  },
  "Blog categories": { "categories.manage": "Manage categories" },
  "Media library": { "media.manage": "Manage blog media" },
  "Package management": {
    "packages.view": "View packages", "packages.create": "Create or duplicate packages", "packages.edit": "Edit package information",
    "packages.delete": "Delete packages", "packages.details": "Manage pricing, package details and catalog settings",
    "packages.status": "Manage package availability",
  },
  "Payment management": { "payments.view": "View payments", "payments.manage": "Manage internal payment notes" },
  "Admin settings": { "settings.manage": "Check admin mail configuration" },
  "Activity logs": { "activity.view": "View activity logs" },
};

export const builtInPermissions = Object.entries(permissionGroups).flatMap(([module, actions]) =>
  Object.entries(actions).map(([key, label]) => ({ key, module, label, builtIn: true }))
);

const packagePermissions = Object.keys(permissionGroups["Package management"]);
export const defaultRoles = [
  { key: SUPER_ADMIN, name: "Super Admin", permissions: [] },
  { key: "admin", name: "Admin", permissions: ["dashboard.view", ...packagePermissions, "payments.view"] },
  { key: "marketing", name: "Marketing", permissions: ["dashboard.view", "blogs.view", "blogs.create", "blogs.edit", "blogs.draft", "blogs.review"] },
  { key: "sales", name: "Sales", permissions: ["dashboard.view", "packages.view", "payments.view"] },
];

export const rootOnlyPermissions = new Set(["users.customize", "roles.manage"]);

export function effectivePermissions(role, overrides, catalog) {
  if (role?.key === SUPER_ADMIN) return [...catalog];
  const granted = new Set(role?.permissions ?? []);
  for (const { key, effect } of overrides ?? []) {
    if (effect === "allow") granted.add(key);
    if (effect === "deny") granted.delete(key);
  }
  return catalog.filter((key) => granted.has(key) && !rootOnlyPermissions.has(key));
}

export function canManageAccount(actor, role, overrides, catalog) {
  if (actor.role === SUPER_ADMIN) return true;
  if (role?.key === SUPER_ADMIN) return false;
  return effectivePermissions(role, overrides, catalog).every((key) =>
    actor.permissions.includes(key) && !key.startsWith("users.") && key !== "settings.manage" && key !== "activity.view"
  );
}
