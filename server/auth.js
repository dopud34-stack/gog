"use strict";

const crypto = require("node:crypto");

const USERNAME_RE = /^[A-Za-z0-9_]{3,24}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

const scrypt = (password, salt) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key))),
  );

class Auth {
  constructor(store, config) {
    this.store = store;
    this.config = config;
    this.secret = config.sessionSecret || "";
    this.dummyHash = null;
    this.cgKey = null;
    this.cgKeyAt = 0;
  }

  async init() {
    if (!this.secret) {
      // Keep one stable secret in the database so sessions survive restarts and redeploys.
      let stored = await this.store.getSetting("session_secret");
      if (!stored) {
        stored = crypto.randomBytes(48).toString("hex");
        await this.store.setSetting("session_secret", stored);
        stored = (await this.store.getSetting("session_secret")) || stored;
      }
      this.secret = stored;
    }
    this.dummyHash = await this.hashPassword("dummy-password-for-timing");
  }

  validateUsername(username) {
    return typeof username === "string" && USERNAME_RE.test(username);
  }
  validatePassword(password) {
    return typeof password === "string" && password.length >= 10 && password.length <= 72;
  }
  validateEmail(email) {
    return email === "" || email == null || (typeof email === "string" && email.length <= 254 && EMAIL_RE.test(email));
  }

  async hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const key = await scrypt(password, salt);
    return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
  }

  async verifyPassword(password, stored) {
    const hash = stored || this.dummyHash;
    const [scheme, saltHex, keyHex] = String(hash).split("$");
    if (scheme !== "scrypt" || !saltHex || !keyHex) return false;
    const expected = Buffer.from(keyHex, "hex");
    const actual = await scrypt(password, Buffer.from(saltHex, "hex"));
    const ok = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
    return ok && !!stored;
  }

  tokenHash(token) {
    return crypto.createHmac("sha256", this.secret).update(String(token)).digest("hex");
  }

  async issueSession(user) {
    const token = crypto.randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + this.config.sessionDays * 86400 * 1000);
    await this.store.createSession(user.id, this.tokenHash(token), expires);
    return token;
  }

  async authenticate(token) {
    if (!token || typeof token !== "string" || token.length > 200) return null;
    const session = await this.store.getSession(this.tokenHash(token));
    if (!session) return null;
    return this.store.getUserById(session.userId);
  }

  async revoke(token) {
    if (token) await this.store.deleteSession(this.tokenHash(token));
  }

  publicUser(user) {
    return { id: user.id, username: user.username, avatarUrl: user.avatarUrl || null, isAdmin: !!user.isAdmin };
  }

  isAdminName(username) {
    return this.config.adminUsernames.includes(String(username).toLowerCase());
  }

  /* ---------------------- CrazyGames signed-token login ---------------------- */

  async cgPublicKey() {
    if (this.cgKey && Date.now() - this.cgKeyAt < 3600 * 1000) return this.cgKey;
    const response = await fetch("https://sdk.crazygames.com/publicKey.json", { signal: AbortSignal.timeout(6000) });
    if (!response.ok) throw new Error("Could not fetch the CrazyGames public key.");
    const body = await response.json();
    this.cgKey = body.publicKey;
    this.cgKeyAt = Date.now();
    return this.cgKey;
  }

  /** Returns the verified JWT payload ({ userId, username, profilePictureUrl, ... }) or throws. */
  async verifyCrazyGamesToken(token) {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) throw new Error("Invalid CrazyGames token.");
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    if (header.alg !== "RS256") throw new Error("Invalid CrazyGames token.");
    const key = await this.cgPublicKey();
    const valid = crypto.verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"));
    if (!valid) throw new Error("CrazyGames token signature is invalid.");
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    if (payload.exp && payload.exp * 1000 < Date.now()) throw new Error("CrazyGames token expired.");
    return payload;
  }
}

module.exports = { Auth, USERNAME_RE };
