import { createApp } from "./app.js";
import { connectDb, disconnectDb } from "./config/db.js";
import { env } from "./config/env.js";
import { logMailboxStatus } from "./utils/mailer.js";

async function start() {
  await connectDb();
  logMailboxStatus();
  if (!env.adminApiKey || !env.superAdminApiKey || env.adminApiKey === env.superAdminApiKey) {
    console.warn("Admin access requires distinct ADMIN_API_KEY and SUPER_ADMIN_API_KEY values.");
  }

  const server = createApp().listen(env.port, () => {
    console.log(`Blog API listening on http://localhost:${env.port}`);
  });

  const shutdown = async () => {
    server.close();
    await disconnectDb();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start().catch((err) => {
  console.error("Failed to start:", err.message);
  process.exit(1);
});
