"use strict";

const { Pool } = require("pg");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      TEXT NOT NULL,
  email         TEXT,
  password_hash TEXT,
  avatar_url    TEXT,
  cg_user_id    TEXT,
  is_admin      BOOLEAN NOT NULL DEFAULT FALSE,
  banned_at     TIMESTAMPTZ,
  ban_reason    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_idx ON users (LOWER(username));
CREATE UNIQUE INDEX IF NOT EXISTS users_cg_user_id_idx ON users (cg_user_id) WHERE cg_user_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE TABLE IF NOT EXISTS reports (
  id          SERIAL PRIMARY KEY,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category    TEXT NOT NULL,
  details     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS matches (
  id           SERIAL PRIMARY KEY,
  mode         TEXT NOT NULL,
  boss         TEXT,
  arena        TEXT,
  outcome      TEXT,
  winner_team  INTEGER,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS match_players (
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hero     TEXT,
  team     INTEGER,
  won      BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (match_id, user_id)
);
CREATE INDEX IF NOT EXISTS match_players_user_idx ON match_players (user_id);
`;

const mapUser = (r) =>
  r && {
    id: r.id, username: r.username, email: r.email, passwordHash: r.password_hash, avatarUrl: r.avatar_url,
    cgUserId: r.cg_user_id, isAdmin: r.is_admin, bannedAt: r.banned_at, banReason: r.ban_reason, createdAt: r.created_at,
  };

class PostgresStore {
  constructor(connectionString) {
    this.kind = "postgres";
    // Railway's internal network (…railway.internal) does not use TLS; public proxy URLs do.
    const internal = /\.railway\.internal/.test(connectionString) || /localhost|127\.0\.0\.1/.test(connectionString);
    this.pool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX) || 10,
      ssl: internal || process.env.PGSSL === "disable" ? false : { rejectUnauthorized: false },
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    });
    this.pool.on("error", (error) => console.error("[db] idle client error:", error.message));
  }

  async init() {
    let lastError;
    for (let attempt = 1; attempt <= 8; attempt++) {
      try {
        await this.pool.query(SCHEMA);
        return;
      } catch (error) {
        lastError = error;
        console.error(`[db] connection attempt ${attempt} failed: ${error.message}`);
        await new Promise((r) => setTimeout(r, Math.min(5000, 500 * attempt)));
      }
    }
    throw lastError;
  }
  async close() { await this.pool.end(); }
  async ping() { await this.pool.query("SELECT 1"); return true; }

  async getSetting(key) {
    const { rows } = await this.pool.query("SELECT value FROM settings WHERE key = $1", [key]);
    return rows[0] ? rows[0].value : null;
  }
  async setSetting(key, value) {
    await this.pool.query(
      "INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
      [key, value],
    );
  }

  async createUser({ username, email = null, passwordHash = null, avatarUrl = null, cgUserId = null, isAdmin = false }) {
    try {
      const { rows } = await this.pool.query(
        `INSERT INTO users (username, email, password_hash, avatar_url, cg_user_id, is_admin)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [username, email, passwordHash, avatarUrl, cgUserId, !!isAdmin],
      );
      return mapUser(rows[0]);
    } catch (error) {
      if (error.code === "23505") {
        const taken = new Error("Username already taken.");
        taken.code = "TAKEN";
        throw taken;
      }
      throw error;
    }
  }
  async getUserById(id) {
    const { rows } = await this.pool.query("SELECT * FROM users WHERE id = $1", [Number(id)]);
    return mapUser(rows[0]) || null;
  }
  async getUserByUsername(name) {
    const { rows } = await this.pool.query("SELECT * FROM users WHERE LOWER(username) = LOWER($1)", [name]);
    return mapUser(rows[0]) || null;
  }
  async getUserByCgId(cgUserId) {
    const { rows } = await this.pool.query("SELECT * FROM users WHERE cg_user_id = $1", [cgUserId]);
    return mapUser(rows[0]) || null;
  }
  async updateUser(id, fields) {
    const columns = { avatarUrl: "avatar_url", isAdmin: "is_admin", username: "username" };
    const sets = [];
    const values = [];
    for (const [key, value] of Object.entries(fields)) {
      if (!columns[key]) continue;
      values.push(value);
      sets.push(`${columns[key]} = $${values.length}`);
    }
    if (!sets.length) return;
    values.push(Number(id));
    await this.pool.query(`UPDATE users SET ${sets.join(", ")} WHERE id = $${values.length}`, values);
  }

  async createSession(userId, tokenHash, expiresAt) {
    await this.pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)", [tokenHash, userId, expiresAt]);
  }
  async getSession(tokenHash) {
    const { rows } = await this.pool.query("SELECT user_id, expires_at FROM sessions WHERE token_hash = $1 AND expires_at > NOW()", [tokenHash]);
    return rows[0] ? { userId: rows[0].user_id, expiresAt: rows[0].expires_at } : null;
  }
  async deleteSession(tokenHash) { await this.pool.query("DELETE FROM sessions WHERE token_hash = $1", [tokenHash]); }
  async deleteUserSessions(userId) { await this.pool.query("DELETE FROM sessions WHERE user_id = $1", [userId]); }

  async createReport({ reporterId, reportedId, category, details }) {
    const { rows } = await this.pool.query(
      "INSERT INTO reports (reporter_id, reported_id, category, details) VALUES ($1, $2, $3, $4) RETURNING id",
      [reporterId, reportedId, category, details],
    );
    return { id: rows[0].id };
  }
  async listReports(limit = 100) {
    const { rows } = await this.pool.query(
      `SELECT r.id, r.category, r.details, r.status, r.created_at, r.reported_id,
              ru.username AS reported_username, ru.banned_at AS reported_banned_at,
              rr.username AS reporter_username
         FROM reports r
         JOIN users ru ON ru.id = r.reported_id
         JOIN users rr ON rr.id = r.reporter_id
        ORDER BY r.id DESC LIMIT $1`,
      [limit],
    );
    return rows;
  }
  async resolveReport(id) {
    const res = await this.pool.query("UPDATE reports SET status = 'resolved' WHERE id = $1", [Number(id)]);
    return res.rowCount > 0;
  }
  async banUser(id, reason) {
    const res = await this.pool.query("UPDATE users SET banned_at = NOW(), ban_reason = $2 WHERE id = $1", [Number(id), reason]);
    return res.rowCount > 0;
  }
  async unbanUser(id) {
    const res = await this.pool.query("UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = $1", [Number(id)]);
    return res.rowCount > 0;
  }

  async recordMatch({ mode, boss, arena, outcome, winnerTeam, durationSec, players }) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        "INSERT INTO matches (mode, boss, arena, outcome, winner_team, duration_sec) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        [mode, boss || null, arena || null, outcome || null, winnerTeam == null ? null : winnerTeam, Math.round(durationSec || 0)],
      );
      for (const p of players) {
        await client.query(
          "INSERT INTO match_players (match_id, user_id, hero, team, won) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
          [rows[0].id, p.userId, p.hero, p.team, !!p.won],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  async getStats(userId) {
    const { rows } = await this.pool.query(
      "SELECT COUNT(*)::int AS matches, COALESCE(SUM(CASE WHEN won THEN 1 ELSE 0 END), 0)::int AS wins FROM match_players WHERE user_id = $1",
      [userId],
    );
    return { matches: rows[0].matches, wins: rows[0].wins, losses: rows[0].matches - rows[0].wins };
  }
  async leaderboard(limit = 20) {
    const { rows } = await this.pool.query(
      `SELECT u.username, SUM(CASE WHEN mp.won THEN 1 ELSE 0 END)::int AS wins, COUNT(*)::int AS matches
         FROM match_players mp JOIN users u ON u.id = mp.user_id
        GROUP BY u.username ORDER BY wins DESC, matches ASC LIMIT $1`,
      [limit],
    );
    return rows;
  }
}
module.exports = { PostgresStore };
