import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { requireAccess } from "../src/middleware/auth.js";

env.superAdminApiKey = "blog-test-key";
env.adminApiKey = "package-test-key";

test("only requests without a key qualify for public reads", () => {
  const read = requireAccess("posts", { publicRead: true });
  const request = { method: "GET", get: () => undefined };
  const headers = new Map();
  const response = {
    vary: (name) => headers.set("Vary", name),
    set: (name, value) => headers.set(name, value),
  };
  read(request, response, (error) => assert.ifError(error));
  assert.equal(request.adminRole, undefined);
  assert.equal(headers.get("Vary"), "x-api-key");
  request.get = () => env.superAdminApiKey;
  read(request, response, (error) => assert.ifError(error));
  assert.equal(request.adminRole, "super_admin");
  assert.equal(headers.get("Cache-Control"), "private, no-store");
});

test("Express rejects cross-role requests before reaching the database", async (t) => {
  const server = createApp().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/api/";
  async function check(key, method, path, status) {
    const headers = { "x-role": "super_admin" };
    if (key) headers["x-api-key"] = key;
    const res = await fetch(url + path, { method, headers });
    await res.text();
    assert.equal(res.status, status, method + " " + path);
  }
  await check(null, "POST", "blog/posts", 401);
  await check("invalid", "GET", "blog/posts?status=all", 401);
  await check(null, "POST", "packages", 401);
  for (const [key, forbidden] of [
    [env.adminApiKey, "blog/posts"],
    [env.adminApiKey, "blog/categories"],
    [env.superAdminApiKey, "packages"],
  ]) {
    await check(key, "GET", forbidden + "?status=all", 403);
    await check(key, "POST", forbidden, 403);
    for (const method of ["GET", "PATCH", "PUT", "DELETE"]) {
      await check(key, method, forbidden + "/example", 403);
    }
  }
  for (const key of [env.adminApiKey, env.superAdminApiKey]) {
    await check(key, "GET", "blog/stats", 403);
    await check(key, "GET", "forms/_health", 403);
  }
  for (const path of ["payments/summary", "payments/orders", "payments/orders/VD-261121-7KQ2XM"]) {
    await check(null, "GET", path, 401);
    await check(env.superAdminApiKey, "GET", path, 403);
    await check(env.adminApiKey, "POST", path, 404);
  }
  // Invalid filters reach the order controller only for the Admin role.
  await check(env.adminApiKey, "GET", "payments/orders?status=invalid", 400);
  await check(env.superAdminApiKey, "GET", "packages/settings", 403);
  await check(env.superAdminApiKey, "PUT", "packages/settings", 403);
  await check(env.superAdminApiKey, "PUT", "packages/reorder", 403);
  await check(env.superAdminApiKey, "POST", "packages/sample/duplicate", 403);
  await check(env.adminApiKey, "GET", "blog/post-categories", 403);
  await check(env.adminApiKey, "GET", "blog/uploads", 403);
  await check(env.adminApiKey, "POST", "blog/uploads", 403);
  await check(env.adminApiKey, "DELETE", "blog/uploads/example.png", 403);
  await check(null, "DELETE", "blog/uploads/example.png", 401);
  await check(env.superAdminApiKey, "DELETE", "blog/uploads/invalid.txt", 400);
  // Authorized writes reach the controllers and fail validation on empty bodies.
  await check(env.superAdminApiKey, "POST", "blog/posts", 400);
  await check(env.superAdminApiKey, "POST", "blog/categories", 400);
  await check(env.adminApiKey, "PUT", "packages/reorder", 400);
});
