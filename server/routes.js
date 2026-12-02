"use strict";

const express = require("express");

const REPORT_CATEGORIES = ["cheating", "harassment", "spam", "inappropriate_name", "other"];

/** Tiny in-memory sliding-window limiter, keyed by IP (+ optional extra key). */
function limiter(max, windowMs, keyFn = () => "") {
  const hits = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, list] of hits) {
      const fresh = list.filter((t) => t > cutoff);
      if (fresh.length) hits.set(key, fresh);
      else hits.delete(key);
    }
  }, windowMs).unref();
  return (req, res, next) => {
    const key = `${req.ip}|${keyFn(req)}`;
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => t > now - windowMs);
    if (list.length >= max) {
      res.setHeader("Retry-After", Math.ceil(windowMs / 1000));
      return res.status(429).json({ error: "Too many attempts. Please wait a moment and try again." });
    }
    list.push(now);
    hits.set(key, list);
    return next();
  };
}

function createApi({ store, auth, config, hub }) {
  const router = express.Router();
  router.use(express.json({ limit: "20kb" }));

  const bearer = (req) => {
    const header = req.headers.authorization || "";
    return header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  };
  const wrap = (fn) => (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch((error) => {
      console.error(`[api] ${req.method} ${req.path} failed:`, error);
      if (!res.headersSent) res.status(500).json({ error: "Server error. Please try again." });
    });

  const requireUser = wrap(async (req, res, next) => {
    const user = await auth.authenticate(bearer(req));
    if (!user) return res.status(401).json({ error: "Please sign in." });
    if (user.bannedAt) return res.status(403).json({ error: `This account has been banned.${user.banReason ? " Reason: " + user.banReason : ""}` });
    req.user = user;
    return next();
  });
  const requireAdmin = (req, res, next) => (req.user.isAdmin ? next() : res.status(403).json({ error: "Admins only." }));
  const guard = (fn) => [requireUser, fn];

  const authLimit = limiter(20, 10 * 60 * 1000, (req) => String((req.body && req.body.username) || "").toLowerCase());

  /* ------------------------------- accounts ------------------------------- */

  router.post("/auth/register", authLimit, wrap(async (req, res) => {
    if (!config.allowPasswordAccounts) return res.status(403).json({ error: "Password accounts are disabled on this server." });
    const { username, password, email } = req.body || {};
    if (!auth.validateUsername(username)) return res.status(400).json({ error: "Username must be 3–24 letters, numbers or underscores." });
    if (!auth.validatePassword(password)) return res.status(400).json({ error: "Password must be 10–72 characters." });
    if (!auth.validateEmail(email)) return res.status(400).json({ error: "That email address does not look valid." });
    let user;
    try {
      user = await store.createUser({
        username, email: email || null, passwordHash: await auth.hashPassword(password), isAdmin: auth.isAdminName(username),
      });
    } catch (error) {
      if (error.code === "TAKEN") return res.status(409).json({ error: "That username is already taken." });
      throw error;
    }
    const token = await auth.issueSession(user);
    return res.status(201).json({ token, user: auth.publicUser(user) });
  }));

  router.post("/auth/login", authLimit, wrap(async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== "string" || typeof password !== "string" || password.length > 200) return res.status(400).json({ error: "Enter your username and password." });
    const user = await store.getUserByUsername(username);
    const ok = await auth.verifyPassword(password, user && user.passwordHash);
    if (!user || !ok) return res.status(401).json({ error: "Wrong username or password." });
    if (user.bannedAt) return res.status(403).json({ error: `This account has been banned.${user.banReason ? " Reason: " + user.banReason : ""}` });
    if (!user.isAdmin && auth.isAdminName(user.username)) {
      await store.updateUser(user.id, { isAdmin: true });
      user.isAdmin = true;
    }
    const token = await auth.issueSession(user);
    return res.json({ token, user: auth.publicUser(user) });
  }));

  router.post("/auth/logout", wrap(async (req, res) => {
    await auth.revoke(bearer(req));
    res.json({ ok: true });
  }));

  router.get("/auth/me", ...guard((req, res) => res.json({ user: auth.publicUser(req.user) })));

  router.post("/auth/crazygames", authLimit, wrap(async (req, res) => {
    const body = req.body || {};
    let identity;
    if (config.crazyGamesTestMode && !body.token) {
      identity = { userId: body.cgUserId, username: body.username, profilePictureUrl: body.avatarUrl };
    } else {
      try {
        identity = await auth.verifyCrazyGamesToken(body.token);
      } catch (error) {
        return res.status(401).json({ error: error.message || "CrazyGames login failed." });
      }
    }
    const cgId = String(identity.userId || "").slice(0, 100);
    if (!cgId) return res.status(401).json({ error: "CrazyGames login failed." });
    let user = await store.getUserByCgId(cgId);
    const avatar = typeof identity.profilePictureUrl === "string" && /^https:\/\//.test(identity.profilePictureUrl) ? identity.profilePictureUrl.slice(0, 500) : null;
    if (!user) {
      const base = String(identity.username || "Knight").replace(/[^A-Za-z0-9_]/g, "").slice(0, 18) || "Knight";
      for (let attempt = 0; attempt < 8 && !user; attempt++) {
        const name = attempt === 0 && base.length >= 3 ? base : `${base.slice(0, 16)}${Math.floor(Math.random() * 9000 + 1000)}`;
        try {
          user = await store.createUser({ username: name.length >= 3 ? name : name + "000", cgUserId: cgId, avatarUrl: avatar, isAdmin: false });
        } catch (error) {
          if (error.code !== "TAKEN") throw error;
        }
      }
      if (!user) return res.status(500).json({ error: "Could not create your account. Try again." });
    } else if (avatar && avatar !== user.avatarUrl) {
      await store.updateUser(user.id, { avatarUrl: avatar });
      user.avatarUrl = avatar;
    }
    if (user.bannedAt) return res.status(403).json({ error: "This account has been banned." });
    const token = await auth.issueSession(user);
    return res.json({ token, user: auth.publicUser(user) });
  }));

  /* -------------------------------- reports -------------------------------- */

  router.post("/reports", limiter(10, 60 * 60 * 1000), ...guard(wrap(async (req, res) => {
    const { targetUserId, category, details } = req.body || {};
    const target = Number(targetUserId);
    if (!Number.isInteger(target) || target === req.user.id) return res.status(400).json({ error: "Choose another player to report." });
    if (!REPORT_CATEGORIES.includes(category)) return res.status(400).json({ error: "Choose a report category." });
    const text = typeof details === "string" ? details.trim() : "";
    if (text.length < 3 || text.length > 1000) return res.status(400).json({ error: "Please describe what happened (3–1000 characters)." });
    if (!(await store.getUserById(target))) return res.status(404).json({ error: "That player does not exist." });
    await store.createReport({ reporterId: req.user.id, reportedId: target, category, details: text });
    return res.status(201).json({ ok: true });
  })));

  /* --------------------------------- admin --------------------------------- */

  router.get("/admin/reports", ...guard(requireAdmin), wrap(async (req, res) => res.json({ reports: await store.listReports(100) })));
  router.post("/admin/reports/:id/resolve", ...guard(requireAdmin), wrap(async (req, res) => {
    const ok = await store.resolveReport(req.params.id);
    return ok ? res.json({ ok: true }) : res.status(404).json({ error: "Report not found." });
  }));
  router.post("/admin/users/:id/ban", ...guard(requireAdmin), wrap(async (req, res) => {
    const id = Number(req.params.id);
    const reason = String((req.body && req.body.reason) || "").trim();
    if (reason.length < 3 || reason.length > 200) return res.status(400).json({ error: "Ban reason must be 3–200 characters." });
    if (id === req.user.id) return res.status(400).json({ error: "You cannot ban yourself." });
    const target = await store.getUserById(id);
    if (!target) return res.status(404).json({ error: "User not found." });
    if (target.isAdmin) return res.status(403).json({ error: "You cannot ban another admin." });
    await store.banUser(id, reason);
    await store.deleteUserSessions(id);
    if (hub) hub.banUser(id, reason);
    return res.json({ ok: true });
  }));
  router.delete("/admin/users/:id/ban", ...guard(requireAdmin), wrap(async (req, res) => {
    const ok = await store.unbanUser(Number(req.params.id));
    return ok ? res.json({ ok: true }) : res.status(404).json({ error: "User not found." });
  }));

  /* ---------------------------------- stats ---------------------------------- */

  router.get("/stats/me", ...guard(wrap(async (req, res) => res.json({ stats: await store.getStats(req.user.id) }))));
  router.get("/leaderboard", wrap(async (req, res) => res.json({ leaderboard: await store.leaderboard(20) })));

  router.use((req, res) => res.status(404).json({ error: "Not found." }));
  return router;
}

module.exports = { createApi, REPORT_CATEGORIES };
