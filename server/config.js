"use strict";

const list = (value) => String(value || "").split(",").map((s) => s.trim()).filter(Boolean);

function loadConfig(env = process.env) {
  const production = env.NODE_ENV === "production" || !!env.RAILWAY_ENVIRONMENT;
  return {
    production,
    port: Number(env.PORT) || 3000,
    host: "0.0.0.0",
    databaseUrl: env.DATABASE_URL || "",
    sessionSecret: env.SESSION_SECRET || "",
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    adminUsernames: list(env.ADMIN_USERNAMES).map((s) => s.toLowerCase()),
    allowPasswordAccounts: env.ALLOW_PASSWORD_ACCOUNTS !== "0" && env.ALLOW_PASSWORD_ACCOUNTS !== "false",
    crazyGamesTestMode: env.CG_TEST_MODE === "1",
    publicDir: env.PUBLIC_DIR || "",
    // Tunables (tests shorten these)
    startDelayMs: Number(env.START_DELAY_MS) || 1500,
    countdownSeconds: env.COUNTDOWN_SECONDS != null && env.COUNTDOWN_SECONDS !== "" ? Number(env.COUNTDOWN_SECONDS) : 3,
    lobbyGraceMs: Number(env.LOBBY_GRACE_MS) || 8000,
    sessionDays: 30,
    maxLobbies: 400,
  };
}

module.exports = { loadConfig };
