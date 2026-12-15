import { connectDb, disconnectDb } from "../config/db.js";
import { AdminRole, AdminUser } from "../models/Admin.js";
import { SUPER_ADMIN } from "../services/adminPermissions.js";
import { hashPassword, normalizedEmail, validPassword } from "../services/adminSecurity.js";
import { initializeAdmin } from "../services/adminSetup.js";

async function migrate() {
  if (process.argv.length > 2) {
    throw new Error("Place the seed credentials in backend/.env and run npm run seed:admin without arguments.");
  }
  const { SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD, ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  const accounts = [
    { key: SUPER_ADMIN, name: "Super Admin", email: normalizedEmail(SUPER_ADMIN_EMAIL), password: SUPER_ADMIN_PASSWORD, primary: true },
    { key: "admin", name: "Admin", email: normalizedEmail(ADMIN_EMAIL), password: ADMIN_PASSWORD, primary: false },
  ];
  if (!ADMIN_EMAIL && !ADMIN_PASSWORD) accounts.pop();
  if (accounts.some(({ email, password }) => !email || !validPassword(password))) {
    throw new Error("In backend/.env, set SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD, and provide both ADMIN credentials if seeding a second account.");
  }
  if (accounts.length === 2 && (accounts[0].email === accounts[1].email || accounts[0].password === accounts[1].password)) {
    throw new Error("The administrative accounts must have distinct emails and passwords.");
  }
  await connectDb();
  await initializeAdmin();
  for (const { key, name, email, password, primary } of accounts) {
    const role = await AdminRole.findOne({ key });
    const existing = await AdminUser.findOne({ email });
    if (existing) {
      if (primary && (!existing.primary || !existing.active || !existing.role.equals(role._id))) {
        throw new Error("The supplied primary email already belongs to a different account. Existing access was preserved.");
      }
      console.log(`Skipped existing ${name} account.`);
      continue;
    }
    if (primary && await AdminUser.exists({ primary: true })) throw new Error("A primary Super Admin already exists.");
    await AdminUser.create({ name, email, passwordHash: await hashPassword(password), role: role._id, primary });
    console.log(`Imported ${name} account.`);
  }
}

try {
  await migrate();
} catch (err) {
  console.error("Admin migration failed:", err.code === 11000 ? "An account already exists." : err.message);
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
