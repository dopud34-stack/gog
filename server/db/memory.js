"use strict";

/* In-memory store: used for local development and the automated tests when no DATABASE_URL is set.
   Everything is lost when the process stops. Production uses db/postgres.js. */
class MemoryStore {
  constructor() {
    this.kind = "memory";
    this.users = new Map();
    this.sessions = new Map();
    this.reports = [];
    this.settings = new Map();
    this.matches = [];
    this.nextUserId = 1;
    this.nextReportId = 1;
  }
  async init() {}
  async close() {}
  async ping() { return true; }

  async getSetting(key) { return this.settings.get(key) || null; }
  async setSetting(key, value) { this.settings.set(key, value); }

  async createUser({ username, email = null, passwordHash = null, avatarUrl = null, cgUserId = null, isAdmin = false }) {
    const lower = username.toLowerCase();
    for (const u of this.users.values()) {
      if (u.username.toLowerCase() === lower || (cgUserId && u.cgUserId === cgUserId)) {
        const error = new Error("Username already taken.");
        error.code = "TAKEN";
        throw error;
      }
    }
    const user = {
      id: this.nextUserId++, username, email, passwordHash, avatarUrl, cgUserId, isAdmin: !!isAdmin,
      bannedAt: null, banReason: null, createdAt: new Date(),
    };
    this.users.set(user.id, user);
    return { ...user };
  }
  async getUserById(id) { const u = this.users.get(Number(id)); return u ? { ...u } : null; }
  async getUserByUsername(name) {
    const lower = String(name).toLowerCase();
    for (const u of this.users.values()) if (u.username.toLowerCase() === lower) return { ...u };
    return null;
  }
  async getUserByCgId(cgUserId) {
    for (const u of this.users.values()) if (u.cgUserId === cgUserId) return { ...u };
    return null;
  }
  async updateUser(id, fields) {
    const u = this.users.get(Number(id));
    if (u) Object.assign(u, fields);
  }

  async createSession(userId, tokenHash, expiresAt) { this.sessions.set(tokenHash, { userId, expiresAt }); }
  async getSession(tokenHash) {
    const s = this.sessions.get(tokenHash);
    if (!s) return null;
    if (s.expiresAt < new Date()) { this.sessions.delete(tokenHash); return null; }
    return { ...s };
  }
  async deleteSession(tokenHash) { this.sessions.delete(tokenHash); }
  async deleteUserSessions(userId) {
    for (const [hash, s] of this.sessions) if (s.userId === userId) this.sessions.delete(hash);
  }

  async createReport({ reporterId, reportedId, category, details }) {
    const report = { id: this.nextReportId++, reporterId, reportedId, category, details, status: "open", createdAt: new Date() };
    this.reports.push(report);
    return report;
  }
  async listReports(limit = 100) {
    return this.reports.slice().reverse().slice(0, limit).map((r) => {
      const reported = this.users.get(r.reportedId);
      const reporter = this.users.get(r.reporterId);
      return {
        id: r.id, category: r.category, details: r.details, status: r.status, created_at: r.createdAt,
        reported_id: r.reportedId, reported_username: reported ? reported.username : "?",
        reported_banned_at: reported ? reported.bannedAt : null, reporter_username: reporter ? reporter.username : "?",
      };
    });
  }
  async resolveReport(id) {
    const r = this.reports.find((x) => x.id === Number(id));
    if (r) r.status = "resolved";
    return !!r;
  }
  async banUser(id, reason) {
    const u = this.users.get(Number(id));
    if (!u) return false;
    u.bannedAt = new Date();
    u.banReason = reason;
    return true;
  }
  async unbanUser(id) {
    const u = this.users.get(Number(id));
    if (!u) return false;
    u.bannedAt = null;
    u.banReason = null;
    return true;
  }

  async recordMatch(match) { this.matches.push({ ...match, at: new Date() }); }
  async getStats(userId) {
    const out = { matches: 0, wins: 0, losses: 0 };
    for (const m of this.matches) {
      const p = m.players.find((x) => x.userId === userId);
      if (!p) continue;
      out.matches++;
      if (p.won) out.wins++;
      else out.losses++;
    }
    return out;
  }
  async leaderboard(limit = 20) {
    const table = new Map();
    for (const m of this.matches) for (const p of m.players) {
      const row = table.get(p.userId) || { userId: p.userId, wins: 0, matches: 0 };
      row.matches++;
      if (p.won) row.wins++;
      table.set(p.userId, row);
    }
    return [...table.values()]
      .sort((a, b) => b.wins - a.wins || a.matches - b.matches)
      .slice(0, limit)
      .map((r) => ({ username: (this.users.get(r.userId) || {}).username || "?", wins: r.wins, matches: r.matches }));
  }
}
module.exports = { MemoryStore };
