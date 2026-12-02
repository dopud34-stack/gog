"use strict";

const http = require("node:http");
const path = require("node:path");
const express = require("express");
const { loadConfig } = require("./config");
const { Auth } = require("./auth");
const { createApi } = require("./routes");
const { Hub } = require("./hub");

const CG_ORIGIN_RE = /^https:\/\/([a-z0-9-]+\.)*(crazygames\.[a-z]{2,3}(\.[a-z]{2})?|crazygamesusercontent\.com)$/i;

function originAllowed(origin, config) {
  if (!origin) return true;
  if (CG_ORIGIN_RE.test(origin)) return true;
  if (config.allowedOrigins.includes("*") || config.allowedOrigins.includes(origin)) return true;
  if (!config.production && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  return false;
}

async function createStore(config) {
  if (config.databaseUrl) {
    const { PostgresStore } = require("./db/postgres");
    return new PostgresStore(config.databaseUrl);
  }
  if (config.production) console.warn("[db] DATABASE_URL is not set: accounts will be lost on every restart. Add a PostgreSQL service on Railway.");
  const { MemoryStore } = require("./db/memory");
  return new MemoryStore();
}

async function createServer(config = loadConfig(), overrides = {}) {
  const store = overrides.store || (await createStore(config));
  await store.init();
  const auth = new Auth(store, config);
  await auth.init();

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);

  const server = http.createServer(app);
  const SocketServer = overrides.SocketServer || require("socket.io").Server;
  const io = new SocketServer(server, {
    cors: {
      origin: (origin, cb) => cb(null, originAllowed(origin, config)),
      credentials: true,
    },
    transports: ["websocket", "polling"],
    pingInterval: 10000,
    pingTimeout: 15000,
    maxHttpBufferSize: 20 * 1024,
  });
  const hub = new Hub({ io, store, auth, config, autoTick: overrides.autoTick !== false });
  hub.attach();

  // Health check for Railway
  app.get(["/health", "/healthz"], async (req, res) => {
    try {
      await store.ping();
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // CORS for the API (needed when the game is hosted elsewhere, e.g. CrazyGames)
  app.use("/api", (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && originAllowed(origin, config)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    res.setHeader("Cache-Control", "no-store");
    return next();
  });
  app.use("/api", createApi({ store, auth, config, hub }));

  // The game itself
  const publicDir = config.publicDir || path.join(__dirname, "..", "public");
  app.use(
    express.static(publicDir, {
      etag: true,
      setHeaders(res, filePath) {
        if (/\.(html|js|css|webmanifest)$/i.test(filePath)) res.setHeader("Cache-Control", "no-cache");
        else res.setHeader("Cache-Control", "public, max-age=604800");
        res.setHeader("X-Content-Type-Options", "nosniff");
      },
    }),
  );
  app.get("*", (req, res) => res.sendFile(path.join(publicDir, "index.html")));

  const listen = () =>
    new Promise((resolve) => {
      server.listen(config.port, config.host, () => resolve(server.address().port));
    });
  const close = async () => {
    hub.shutdown();
    await new Promise((resolve) => io.close(() => resolve()));
    if (server.listening) await new Promise((resolve) => server.close(() => resolve()));
    await store.close();
  };
  return { app, server, io, hub, store, auth, listen, close, config };
}

async function main() {
  const config = loadConfig();
  const app = await createServer(config);
  const port = await app.listen();
  console.log(`[server] Gilded Knight online server listening on ${config.host}:${port} (${config.production ? "production" : "development"}, db: ${app.store.kind})`);
  const shutdown = async (signal) => {
    console.log(`[server] ${signal} received, shutting down`);
    const timer = setTimeout(() => process.exit(0), 8000);
    timer.unref();
    try { await app.close(); } catch { /* ignore */ }
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (error) => console.error("[server] unhandled rejection:", error));
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[server] fatal:", error);
    process.exit(1);
  });
}

module.exports = { createServer, originAllowed };
