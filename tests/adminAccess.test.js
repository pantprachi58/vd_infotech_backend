import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import net from "node:net";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { connectDb, disconnectDb } from "../src/config/db.js";
import { env } from "../src/config/env.js";
import { AdminRole, AdminUser } from "../src/models/Admin.js";
import { Category } from "../src/models/Category.js";
import { Package } from "../src/models/Package.js";
import { PackageSettings } from "../src/models/PackageSettings.js";
import { canManageAccount, effectivePermissions } from "../src/services/adminPermissions.js";
import { hashPassword, normalizedEmail } from "../src/services/adminSecurity.js";
import { initializeAdmin } from "../src/services/adminSetup.js";

const password = "test account password 712";
const rootPassword = "test root password 239";
const mongo = process.env.ADMIN_TEST_MONGODB_URI;

test("administrative email fields accept mailbox addresses and reject display names and comments", () => {
  assert.equal(normalizedEmail(" TEAM+admin@Example.test "), "team+admin@example.test");
  for (const value of ["team@example.test (comment)", "team@example.test(comment)", "Team <team@example.test>", "team@-example.test"]) {
    assert.equal(normalizedEmail(value), "");
  }
});

test("individual allow and deny override role defaults and cannot grant Super Admin capabilities", () => {
  const catalog = ["blogs.view", "blogs.publish", "packages.view", "roles.manage"];
  const role = { key: "marketing", permissions: ["blogs.view", "packages.view", "roles.manage", "custom.retired"] };
  const overrides = [{ key: "blogs.view", effect: "deny" }, { key: "blogs.publish", effect: "allow" }];
  assert.deepEqual(effectivePermissions(role, overrides, catalog), ["blogs.publish", "packages.view"]);
  assert.deepEqual(effectivePermissions({ key: "super_admin" }, overrides, catalog), catalog);
  assert.equal(canManageAccount({ role: "admin", permissions: ["blogs.view"] }, role, [], catalog), false);
  assert.equal(canManageAccount({ role: "sales", permissions: catalog }, { key: "super_admin" }, [], catalog), false);
});

async function listen(t, listener) {
  const server = listener.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections?.(); });
  return server.address().port;
}

function http(port) {
  return async (path, { method = "GET", token, body, status = 200, headers = {} } = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }), ...headers },
    });
    const json = response.status === 204 ? null : await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${json?.error ?? ""}`);
    return json;
  };
}

test("Express rejects anonymous mutations and legacy or forged credentials", async (t) => {
  const call = http(await listen(t, createApp()));
  await call("admin/users", { status: 401, headers: { "x-role": "super_admin" } });
  await call("blog/posts?status=all", { status: 401, headers: { "x-api-key": "legacy-key" } });
  await call("blog/posts", { method: "POST", status: 401 });
  await call("packages", { method: "POST", status: 401 });
  await call("payments/orders", { status: 401, token: "invalid" });
});

function smtpServer(messages) {
  return net.createServer((socket) => {
    let buffer = "";
    let data = null;
    socket.setEncoding("utf8");
    socket.write("220 test ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk;
      while (buffer.includes("\r\n")) {
        const index = buffer.indexOf("\r\n");
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (data !== null) {
          if (line === ".") {
            messages.push(data);
            data = null;
            socket.write("250 message received\r\n");
          } else data += line + "\r\n";
        } else if (line.startsWith("EHLO")) {
          socket.write("250-test\r\n250 AUTH PLAIN\r\n");
        } else if (line.startsWith("AUTH")) {
          socket.write("235 authenticated\r\n");
        } else if (line === "DATA") {
          data = "";
          socket.write("354 end with a dot\r\n");
        } else if (line === "QUIT") {
          socket.end("221 closing\r\n");
        } else {
          socket.write("250 ok\r\n");
        }
      }
    });
  });
}

test("MongoDB sessions, independent workflows, scoped dashboard and single-use emailed recovery", { skip: !mongo, timeout: 180000 }, async (t) => {
  const uri = new URL(mongo);
  uri.pathname = `/vd_admin_test_${randomUUID().replaceAll("-", "")}`;
  const conn = await connectDb(uri.toString());
  t.after(async () => {
    try {
      assert.match(conn.name, /^vd_admin_test_[a-f0-9]{32}$/);
      await conn.dropDatabase();
    } finally {
      await disconnectDb();
    }
  });
  await initializeAdmin();
  await initializeAdmin();
  const messages = [];
  const smtpPort = await listen(t, smtpServer(messages));
  env.adminSiteUrl = "http://localhost:3000";
  Object.assign(process.env, {
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtpPort), SMTP_SECURE: "false",
    ADMIN_SMTP_USER: "account@example.test", ADMIN_SMTP_PASS: "local-test",
  });

  const rootRole = await AdminRole.findOne({ key: "super_admin" });
  const root = await AdminUser.create({
    name: "Root", email: "root@example.test", passwordHash: await hashPassword(rootPassword), role: rootRole.id, primary: true,
  });
  const call = http(await listen(t, createApp()));
  const login = (email, value = password, status = 200) => call("admin/auth/login", { method: "POST", body: { email, password: value }, status });
  const rootToken = (await login(root.email, rootPassword)).token;
  const roles = (await call("admin/roles", { token: rootToken })).data.roles;
  const create = async (name, key) => (await call("admin/users", {
    token: rootToken, method: "POST", status: 201,
    body: { name, email: name.toLowerCase() + "@example.test", password, roleId: roles.find((role) => role.key === key).id },
  })).data;

  const author = await create("Author", "marketing");
  const sale = await create("Sale", "sales");
  const operator = await create("Operator", "admin");
  const authorToken = (await login(author.email)).token;
  const saleToken = (await login(sale.email)).token;
  const operatorToken = (await login(operator.email)).token;
  await login(author.email, "wrong password", 401);
  assert.equal(author.passwordHash, undefined);

  const custom = (await call("admin/roles", {
    token: rootToken, method: "POST", status: 201,
    body: { key: "workflow", name: "Workflow", permissions: ["blogs.approve", "blogs.publish"] },
  })).data;
  await call("admin/users/" + sale.id, { token: rootToken, method: "PATCH", body: { roleId: custom.id } });
  assert.equal((await call("admin/auth/session", { token: saleToken })).data.role, "workflow");
  await call("admin/users/" + root.id, { token: operatorToken, method: "PATCH", body: { active: false }, status: 403 });
  await call("admin/users/" + root.id, { token: rootToken, method: "PATCH", body: { active: false }, status: 403 });
  await call("admin/users/" + author.id + "/permissions", {
    token: authorToken, method: "PUT", body: { overrides: [] }, status: 403,
  });

  await Category.create({ name: "News", slug: "news" });
  const blog = { title: "Workflow test", date: "2026-05-01", excerpt: "Test excerpt", image: "/images/test.png", category: "news",
    blocks: [{ type: "p", runs: [{ text: "Test body" }] }] };
  await call("blog/posts", { token: authorToken, method: "POST", body: { ...blog, status: "published" }, status: 400 });
  const post = (await call("blog/posts", { token: authorToken, method: "POST", body: { ...blog, status: "draft" }, status: 201 })).data;
  const postPath = "blog/posts/" + post.slug;
  const transition = (status, token, expected = 200, other = {}) => call(postPath, { token, method: "PATCH", body: { ...other, status }, status: expected });
  await call(postPath, { status: 404 });
  await transition("pending", authorToken);
  await transition("approved", authorToken, 403);
  await call(postPath, { token: saleToken, status: 403 });
  await transition("approved", saleToken, 403, { title: "Injected edit" });
  assert.deepEqual(Object.keys((await transition("approved", saleToken)).data).sort(), ["id", "slug", "status"]);
  await transition("published", authorToken, 403);
  await transition("published", saleToken);
  assert.equal((await call(postPath)).data.title, blog.title);
  await call(postPath, { token: authorToken, method: "PATCH", body: { title: "Bypass" }, status: 403 });
  await transition("draft", saleToken);
  await call(postPath, { status: 404 });

  const overrides = [{ key: "blogs.view", effect: "deny" }, { key: "packages.view", effect: "allow" }];
  const modified = await call("admin/users/" + author.id + "/permissions", { method: "PUT", token: rootToken, body: { overrides } });
  assert(modified.data.permissions.includes("packages.view"));
  await call("blog/posts", { token: authorToken, status: 403 });
  const authorDashboard = (await call("admin/dashboard", { token: authorToken })).data;
  assert.deepEqual(Object.keys(authorDashboard), ["packages"]);
  assert.deepEqual(Object.keys((await call("admin/dashboard", { token: rootToken })).data).sort(),
    ["activity", "blogs", "logins", "packages", "payments", "users"]);
  assert((await call(postPath + "/history", { token: rootToken })).data.some(({ type }) => type === "blog_published"));
  assert((await call("admin/activity?module=authentication&type=login_failed", { token: rootToken })).data.some((log) => log.actorEmail === author.email));

  await call("payments/orders", { token: authorToken, status: 403 });
  await call("payments/orders", { token: operatorToken });
  await call("payments/orders/example/notes", { method: "PATCH", token: operatorToken, body: { notes: "Internal" }, status: 403 });

  // Validate each package field group independently before exercising business workflows.
  await PackageSettings.collection.insertOne({ key: "default", plans: [], currencies: [], billingPeriods: [] });
  await Package.create({ slug: "permission-test", name: "Permission test", category: "test", menu: { label: "Permission test" } });
  const setOperatorPermissions = (overrides) => call("admin/users/" + operator.id + "/permissions", {
    token: rootToken, method: "PUT", body: { overrides },
  });
  const packagePath = "packages/permission-test";
  const patchPackage = (body, status = 200) => call(packagePath, { token: operatorToken, method: "PATCH", body, status });
  await setOperatorPermissions([{ key: "packages.edit", effect: "deny" }, { key: "packages.details", effect: "deny" }]);
  await patchPackage({ status: "published" });
  await patchPackage({ menu: { visible: false } });
  await patchPackage({ name: "Unauthorized" }, 403);
  await patchPackage({ terms: ["Unauthorized"] }, 403);
  await setOperatorPermissions([{ key: "packages.status", effect: "deny" }]);
  await patchPackage({ menu: { label: "Updated label" }, terms: ["Updated terms"] });
  await patchPackage({ status: "archived" }, 403);
  await call("packages", { token: operatorToken, method: "POST", body: { name: "No publish", status: "published" }, status: 403 });

  await setOperatorPermissions([{ key: "users.status", effect: "allow" }, { key: "users.assign", effect: "allow" }]);
  await call("admin/users/" + root.id, { token: operatorToken, method: "PATCH", body: { active: false }, status: 403 });
  await call("admin/users/" + author.id, { token: operatorToken, method: "PATCH", body: { roleId: rootRole.id }, status: 403 });
  const customPermission = { key: "custom.integration", label: "Integration", module: "Integrations" };
  await call("admin/permissions", { token: operatorToken, method: "POST", body: customPermission, status: 403 });
  await call("admin/permissions", { token: rootToken, method: "POST", body: customPermission, status: 201 });
  await call("admin/permissions/" + customPermission.key, { token: rootToken, method: "PATCH", body: { ...customPermission, label: "Internal integration" }, status: 204 });
  await call("admin/permissions/" + customPermission.key, { token: rootToken, method: "DELETE", status: 204 });
  await call("admin/permissions/blogs.view", { token: rootToken, method: "DELETE", status: 400 });

  const recovery = (email) => call("admin/auth/forgot-password", { method: "POST", status: 202, body: { email } });
  assert.deepEqual(await recovery(author.email), await recovery("unknown@example.test"));
  for (let count = 0; !messages.length && count < 60; count += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(messages.length, 1);
  const token = messages[0].replace(/=\r\n/g, "").match(/\/admin\/reset-password#([a-z\d_-]{43})/i)?.[1];
  assert(token, "the SMTP message contains a reset token");
  assert.equal(await AdminUser.exists({ resetHash: token }), null);
  const newPassword = "updated private test password";
  await call("admin/auth/reset-password", { method: "POST", body: { token, password: newPassword }, status: 204 });
  await call("admin/auth/reset-password", { method: "POST", body: { token, password: newPassword }, status: 400 });
  await call("admin/auth/session", { token: authorToken, status: 401 });
  await login(author.email, password, 401);
  const renewed = (await login(author.email, newPassword)).token;
  await call("admin/auth/logout", { method: "POST", token: renewed, status: 204 });
  await call("admin/auth/session", { token: renewed, status: 401 });

  await call("admin/users/" + sale.id, { token: rootToken, method: "PATCH", body: { active: false } });
  await call("admin/auth/session", { token: saleToken, status: 401 });
  await login(sale.email, password, 401);
});
