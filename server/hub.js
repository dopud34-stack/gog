"use strict";

const crypto = require("node:crypto");
const { HERO_IDS, BOSS_IDS } = require("./sim/data");
const { MatchRuntime } = require("./runtime");

const MAX_PLAYERS = 4;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const EXPIRED_MEMORY_MS = 5 * 60 * 1000;

class Bucket {
  constructor(capacity, perSecond) {
    this.capacity = capacity;
    this.perSecond = perSecond;
    this.tokens = capacity;
    this.last = Date.now();
    this.warnedAt = 0;
  }
  take() {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

class Hub {
  constructor({ io, store, auth, config, autoTick = true }) {
    this.io = io;
    this.store = store;
    this.auth = auth;
    this.config = config;
    this.autoTick = autoTick;
    this.sockets = new Map(); // userId -> socket
    this.lobbies = new Map(); // code -> lobby
    this.userLobby = new Map(); // userId -> code
    this.graceTimers = new Map(); // userId -> timeout
    this.expired = new Map(); // userId -> expiry time (reconnect window ran out)
    this.directoryTimer = null;
  }

  attach() {
    this.io.use(async (socket, next) => {
      try {
        const token = socket.handshake && socket.handshake.auth && socket.handshake.auth.token;
        const user = await this.auth.authenticate(token);
        if (!user) return next(new Error("AUTH_REQUIRED"));
        socket.data.user = user;
        return next();
      } catch (error) {
        console.error("[socket] auth error:", error.message);
        return next(new Error("AUTH_REQUIRED"));
      }
    });
    this.io.on("connection", (socket) => this.onConnection(socket));
    this.sweeper = setInterval(() => this.sweepExpired(), 60000);
    if (this.sweeper.unref) this.sweeper.unref();
  }

  shutdown() {
    clearInterval(this.sweeper);
    clearTimeout(this.directoryTimer);
    for (const t of this.graceTimers.values()) clearTimeout(t);
    for (const lobby of this.lobbies.values()) if (lobby.runtime) lobby.runtime.stop();
  }

  sweepExpired() {
    const now = Date.now();
    for (const [userId, until] of this.expired) if (until < now) this.expired.delete(userId);
  }

  /* ------------------------------ helpers ------------------------------ */

  genCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
      const bytes = crypto.randomBytes(6);
      let code = "";
      for (let i = 0; i < 6; i++) code += CODE_CHARS[bytes[i] % CODE_CHARS.length];
      if (!this.lobbies.has(code)) return code;
    }
    throw new Error("Could not allocate a lobby code.");
  }

  room(lobby) {
    return `lobby:${lobby.code}`;
  }

  lobbyOf(userId) {
    const code = this.userLobby.get(userId);
    return code ? this.lobbies.get(code) || null : null;
  }

  freeSlot(lobby) {
    const used = new Set([...lobby.players.values()].map((p) => p.slot));
    for (let slot = 0; slot < lobby.maxPlayers; slot++) if (!used.has(slot)) return slot;
    return -1;
  }

  defaultTeam(lobby, slot) {
    return lobby.mode === "pvp" ? slot % 2 : 0;
  }

  canStart(lobby) {
    if (lobby.state !== "waiting") return false;
    const players = [...lobby.players.values()];
    if (players.length < 2 || !players.every((p) => p.ready)) return false;
    if (lobby.mode === "pvp") return new Set(players.map((p) => p.team)).size === 2;
    return true;
  }

  lobbyState(lobby) {
    const players = [...lobby.players.values()].sort((a, b) => a.slot - b.slot);
    return {
      code: lobby.code,
      mode: lobby.mode,
      isPrivate: lobby.isPrivate,
      hostUserId: lobby.hostUserId,
      boss: lobby.boss,
      arena: lobby.arena,
      maxPlayers: lobby.maxPlayers,
      state: lobby.state,
      canStart: this.canStart(lobby),
      players: players.map((p) => ({
        id: p.id, username: p.username, avatarUrl: p.avatarUrl, hero: p.hero, ready: p.ready, team: p.team,
        slot: p.slot, isHost: p.id === lobby.hostUserId, ping: p.ping,
      })),
    };
  }

  broadcastLobby(lobby) {
    this.io.to(this.room(lobby)).emit("lobby:state", this.lobbyState(lobby));
    this.scheduleDirectory();
  }

  directory() {
    const out = [];
    for (const lobby of this.lobbies.values()) {
      if (lobby.isPrivate || lobby.state === "playing") continue;
      const host = lobby.players.get(lobby.hostUserId);
      out.push({
        code: lobby.code, hostName: host ? host.username : "Unknown", mode: lobby.mode, locked: false,
        playerCount: lobby.players.size, maxPlayers: lobby.maxPlayers,
      });
    }
    return out.slice(0, 60);
  }

  scheduleDirectory() {
    if (this.directoryTimer) return;
    this.directoryTimer = setTimeout(() => {
      this.directoryTimer = null;
      this.io.emit("lobby:list", this.directory());
    }, 250);
    if (this.directoryTimer.unref) this.directoryTimer.unref();
  }

  addPlayer(lobby, socket, hero) {
    const user = socket.data.user;
    const slot = this.freeSlot(lobby);
    const player = {
      id: user.id, username: user.username, avatarUrl: user.avatarUrl || null,
      hero: HERO_IDS.includes(hero) ? hero : "knight", ready: false, slot, team: this.defaultTeam(lobby, slot), ping: null,
    };
    lobby.players.set(user.id, player);
    this.userLobby.set(user.id, lobby.code);
    if (typeof socket.join === "function") socket.join(this.room(lobby));
    return player;
  }

  /** Removes a user from their lobby (and forfeits an active match). */
  removeFromLobby(userId, { notify = null } = {}) {
    const lobby = this.lobbyOf(userId);
    if (!lobby) return;
    const socket = this.sockets.get(userId);
    clearTimeout(this.graceTimers.get(userId));
    this.graceTimers.delete(userId);
    if (lobby.runtime && !lobby.runtime.ended) lobby.runtime.forfeitUser(userId);
    lobby.players.delete(userId);
    this.userLobby.delete(userId);
    if (socket && typeof socket.leave === "function") socket.leave(this.room(lobby));
    if (socket && notify) socket.emit("lobby:kicked", { message: notify });

    if (!lobby.players.size) {
      if (lobby.runtime) lobby.runtime.stop();
      clearTimeout(lobby.startTimer);
      this.lobbies.delete(lobby.code);
      this.scheduleDirectory();
      return;
    }
    if (lobby.hostUserId === userId) {
      const next = [...lobby.players.values()].sort((a, b) => a.slot - b.slot)[0];
      lobby.hostUserId = next.id;
    }
    if (lobby.state === "starting") {
      clearTimeout(lobby.startTimer);
      lobby.state = "waiting";
    }
    for (const p of lobby.players.values()) if (lobby.state === "waiting") p.ready = false;
    this.broadcastLobby(lobby);
  }

  /* ------------------------------ connection ------------------------------ */

  onConnection(socket) {
    const user = socket.data.user;
    // One live connection per account: the newest wins.
    const previous = this.sockets.get(user.id);
    if (previous && previous !== socket) {
      previous.data.replaced = true;
      try { previous.disconnect(true); } catch { /* already gone */ }
    }
    this.sockets.set(user.id, socket);
    clearTimeout(this.graceTimers.get(user.id));
    this.graceTimers.delete(user.id);

    if (user.bannedAt) {
      socket.emit("account:banned", { reason: user.banReason || "" });
      socket.disconnect(true);
      return;
    }

    const buckets = { general: new Bucket(40, 12), input: new Bucket(160, 90) };
    const guard = (bucket) => {
      if (bucket.take()) return true;
      if (Date.now() - bucket.warnedAt > 3000) {
        bucket.warnedAt = Date.now();
        socket.emit("security:warning", { message: "Too many requests. Slow down." });
      }
      return false;
    };
    const handle = (event, handler, bucketName = "general") => {
      socket.on(event, (...args) => {
        const ack = typeof args[args.length - 1] === "function" ? args.pop() : () => {};
        if (!guard(buckets[bucketName])) return ack({ ok: false, error: "Too many requests. Slow down." });
        const payload = args[0];
        Promise.resolve()
          .then(() => handler(socket, payload, ack))
          .catch((error) => {
            console.error(`[socket] ${event} failed:`, error);
            ack({ ok: false, error: "Server error. Try again." });
          });
      });
    };

    handle("lobby:list:request", (s, p, ack) => ack({ ok: true, lobbies: this.directory() }));
    handle("lobby:ping", (s, p, ack) => ack({ ok: true, t: Date.now() }));
    handle("presence:ping", (s, ms) => this.onPresencePing(s, ms));
    handle("lobby:create", (s, p, ack) => this.onCreate(s, p, ack));
    handle("lobby:join", (s, p, ack) => this.onJoin(s, p, ack));
    handle("lobby:leave", (s, p, ack) => { this.removeFromLobby(s.data.user.id); ack({ ok: true }); });
    handle("lobby:kick", (s, p, ack) => this.onKick(s, p, ack));
    handle("lobby:team", (s, p, ack) => this.onTeam(s, p, ack));
    handle("lobby:hero", (s, p, ack) => this.onHero(s, p, ack));
    handle("lobby:ready", (s, p, ack) => this.onReady(s, p, ack));
    handle("lobby:settings", (s, p, ack) => this.onSettings(s, p, ack));
    handle("lobby:start", (s, p, ack) => this.onStart(s, p, ack));
    handle("match:return", (s, p, ack) => this.onReturn(s, ack));
    handle("match:input", (s, p) => this.onInput(s, p), "input");

    socket.on("disconnect", () => this.onDisconnect(socket));

    // Returning player: restore a reserved match slot, or let them know it expired.
    const lobby = this.lobbyOf(user.id);
    if (lobby && lobby.state === "playing" && lobby.runtime && !lobby.runtime.ended) {
      if (!lobby.runtime.attach(user.id, socket, true)) {
        // Their 30-second window ran out while they were away.
        this.removeFromLobby(user.id);
        socket.emit("match:resume-expired", { message: "The 30-second reconnect window expired." });
      }
    } else if (lobby) {
      if (typeof socket.join === "function") socket.join(this.room(lobby));
      socket.emit("lobby:state", this.lobbyState(lobby));
    } else if (this.expired.has(user.id)) {
      this.expired.delete(user.id);
      socket.emit("match:resume-expired", { message: "The 30-second reconnect window expired." });
    }
  }

  onDisconnect(socket) {
    const user = socket.data.user;
    if (!user || this.sockets.get(user.id) !== socket) return;
    this.sockets.delete(user.id);
    if (socket.data.replaced) return;
    const lobby = this.lobbyOf(user.id);
    if (!lobby) return;
    if (lobby.state === "playing" && lobby.runtime && !lobby.runtime.ended) {
      lobby.runtime.markDisconnected(user.id);
      return;
    }
    // In a waiting lobby: give a short grace period for flaky connections, then leave.
    clearTimeout(this.graceTimers.get(user.id));
    const timer = setTimeout(() => {
      this.graceTimers.delete(user.id);
      if (!this.sockets.has(user.id)) this.removeFromLobby(user.id);
    }, this.config.lobbyGraceMs);
    if (timer.unref) timer.unref();
    this.graceTimers.set(user.id, timer);
  }

  /** Called by the API when an admin bans an account. */
  banUser(userId, reason) {
    const socket = this.sockets.get(userId);
    if (socket) {
      socket.emit("account:banned", { reason: reason || "" });
      this.removeFromLobby(userId);
      socket.disconnect(true);
    } else this.removeFromLobby(userId);
  }

  /* ------------------------------ handlers ------------------------------ */

  fail(ack, error) {
    ack({ ok: false, error });
    return false;
  }

  onPresencePing(socket, ms) {
    const userId = socket.data.user.id;
    const value = Number(ms);
    if (!Number.isFinite(value)) return;
    const lobby = this.lobbyOf(userId);
    if (!lobby) return;
    const player = lobby.players.get(userId);
    if (player) player.ping = Math.max(0, Math.min(9999, Math.round(value)));
    if (lobby.runtime && !lobby.runtime.ended) lobby.runtime.setPing(userId, value);
    else if (lobby.state === "waiting" && Date.now() - (lobby.pingBroadcastAt || 0) > 2500) {
      lobby.pingBroadcastAt = Date.now();
      this.io.to(this.room(lobby)).emit("lobby:state", this.lobbyState(lobby));
    }
  }

  onCreate(socket, payload, ack) {
    const user = socket.data.user;
    if (this.lobbies.size >= this.config.maxLobbies) return this.fail(ack, "The server is full. Try again shortly.");
    const existing = this.lobbyOf(user.id);
    if (existing && existing.state === "playing") return this.fail(ack, "You are already in a match.");
    if (existing) this.removeFromLobby(user.id);
    const mode = payload && payload.mode === "pvp" ? "pvp" : "coop";
    const lobby = {
      code: this.genCode(), mode, isPrivate: !!(payload && payload.isPrivate), hostUserId: user.id,
      boss: "sentinel", arena: "sentinel", maxPlayers: MAX_PLAYERS, state: "waiting", players: new Map(), runtime: null, startTimer: null,
    };
    this.lobbies.set(lobby.code, lobby);
    this.addPlayer(lobby, socket, payload && payload.hero);
    this.broadcastLobby(lobby);
    return ack({ ok: true, lobby: this.lobbyState(lobby) });
  }

  onJoin(socket, payload, ack) {
    const user = socket.data.user;
    const code = String((payload && payload.code) || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
    if (code.length !== 6) return this.fail(ack, "Enter a 6-character lobby code.");
    const lobby = this.lobbies.get(code);
    if (!lobby) return this.fail(ack, "Lobby not found.");
    if (lobby.players.has(user.id)) {
      if (typeof socket.join === "function") socket.join(this.room(lobby));
      return ack({ ok: true, lobby: this.lobbyState(lobby) });
    }
    if (lobby.state !== "waiting") return this.fail(ack, "That match has already started.");
    if (lobby.players.size >= lobby.maxPlayers) return this.fail(ack, "That lobby is full.");
    const existing = this.lobbyOf(user.id);
    if (existing && existing.state === "playing") return this.fail(ack, "You are already in a match.");
    if (existing) this.removeFromLobby(user.id);
    this.addPlayer(lobby, socket, payload && payload.hero);
    for (const p of lobby.players.values()) p.ready = false;
    this.broadcastLobby(lobby);
    return ack({ ok: true, lobby: this.lobbyState(lobby) });
  }

  requireLobby(socket, ack, { host = false, waiting = true } = {}) {
    const user = socket.data.user;
    const lobby = this.lobbyOf(user.id);
    if (!lobby) return this.fail(ack, "You are not in a lobby.");
    if (host && lobby.hostUserId !== user.id) return this.fail(ack, "Only the host can do that.");
    if (waiting && lobby.state !== "waiting") return this.fail(ack, "The match has already started.");
    return lobby;
  }

  onKick(socket, payload, ack) {
    const lobby = this.requireLobby(socket, ack, { host: true });
    if (!lobby) return;
    const targetId = Number(payload && payload.userId);
    if (targetId === socket.data.user.id) return this.fail(ack, "You cannot kick yourself.");
    if (!lobby.players.has(targetId)) return this.fail(ack, "That player is not in the lobby.");
    this.removeFromLobby(targetId, { notify: "The host removed you from the lobby." });
    return ack({ ok: true });
  }

  onTeam(socket, payload, ack) {
    const lobby = this.requireLobby(socket, ack);
    if (!lobby) return;
    if (lobby.mode !== "pvp") return this.fail(ack, "Teams only exist in PvP.");
    const team = payload && Number(payload.team) === 1 ? 1 : 0;
    const me = lobby.players.get(socket.data.user.id);
    me.team = team;
    me.ready = false;
    this.broadcastLobby(lobby);
    return ack({ ok: true });
  }

  onHero(socket, payload, ack) {
    const lobby = this.requireLobby(socket, ack);
    if (!lobby) return;
    const hero = payload && payload.hero;
    if (!HERO_IDS.includes(hero)) return this.fail(ack, "Unknown champion.");
    lobby.players.get(socket.data.user.id).hero = hero;
    this.broadcastLobby(lobby);
    return ack({ ok: true });
  }

  onReady(socket, payload, ack) {
    const lobby = this.requireLobby(socket, ack);
    if (!lobby) return;
    lobby.players.get(socket.data.user.id).ready = !!(payload && payload.ready);
    this.broadcastLobby(lobby);
    return ack({ ok: true });
  }

  onSettings(socket, payload, ack) {
    const lobby = this.requireLobby(socket, ack, { host: true });
    if (!lobby) return;
    if (!payload || typeof payload !== "object") return this.fail(ack, "Invalid request.");
    let clearReady = false;
    if (typeof payload.isPrivate === "boolean") lobby.isPrivate = payload.isPrivate;
    if (payload.boss !== undefined) {
      if (!BOSS_IDS.includes(payload.boss)) return this.fail(ack, "Unknown boss.");
      if (payload.boss !== lobby.boss) clearReady = true;
      lobby.boss = payload.boss;
    }
    if (payload.arena !== undefined) {
      if (!BOSS_IDS.includes(payload.arena)) return this.fail(ack, "Unknown arena.");
      if (payload.arena !== lobby.arena) clearReady = true;
      lobby.arena = payload.arena;
    }
    if (payload.mode !== undefined) {
      if (payload.mode !== "coop" && payload.mode !== "pvp") return this.fail(ack, "Unknown mode.");
      if (payload.mode !== lobby.mode) {
        lobby.mode = payload.mode;
        clearReady = true;
        for (const p of lobby.players.values()) p.team = this.defaultTeam(lobby, p.slot);
      }
    }
    if (clearReady) for (const p of lobby.players.values()) p.ready = false;
    this.broadcastLobby(lobby);
    return ack({ ok: true });
  }

  onStart(socket, payload, ack) {
    const lobby = this.requireLobby(socket, ack, { host: true });
    if (!lobby) return;
    if (!this.canStart(lobby)) {
      return this.fail(ack, lobby.players.size < 2 ? "At least 2 knights are needed to start." : lobby.mode === "pvp" && new Set([...lobby.players.values()].map((p) => p.team)).size < 2 ? "PvP needs players on both teams." : "Everyone must be ready.");
    }
    lobby.state = "starting";
    this.io.to(this.room(lobby)).emit("lobby:starting", this.lobbyState(lobby));
    this.scheduleDirectory();
    lobby.startTimer = setTimeout(() => this.startMatch(lobby), this.config.startDelayMs);
    if (lobby.startTimer.unref) lobby.startTimer.unref();
    return ack({ ok: true });
  }

  startMatch(lobby) {
    if (!this.lobbies.has(lobby.code) || lobby.state !== "starting") return;
    if (lobby.players.size < 2) {
      lobby.state = "waiting";
      this.broadcastLobby(lobby);
      return;
    }
    lobby.state = "playing";
    lobby.runtime = new MatchRuntime({
      lobby,
      io: this.io,
      room: this.room(lobby),
      config: this.config,
      autoTick: this.autoTick,
      onEnd: (result, durationSec) => this.onMatchEnd(lobby, result, durationSec),
    });
    lobby.runtime.start(this.sockets);
    this.scheduleDirectory();
  }

  onMatchEnd(lobby, result, durationSec) {
    const runtime = lobby.runtime;
    const roster = runtime ? runtime.roster : [];
    lobby.state = "waiting";
    lobby.runtime = null;
    // Players who never came back are removed; everyone else returns to the waiting room.
    for (const [userId, member] of runtime ? runtime.members : []) {
      if (member.expired || !this.sockets.has(userId)) {
        if (member.expired) this.expired.set(userId, Date.now() + EXPIRED_MEMORY_MS);
        lobby.players.delete(userId);
        this.userLobby.delete(userId);
        clearTimeout(this.graceTimers.get(userId));
      }
    }
    if (lobby.players.size && !lobby.players.has(lobby.hostUserId)) lobby.hostUserId = [...lobby.players.values()].sort((a, b) => a.slot - b.slot)[0].id;
    for (const p of lobby.players.values()) p.ready = false;
    if (!lobby.players.size) {
      this.lobbies.delete(lobby.code);
    }
    this.scheduleDirectory();

    const coop = lobby.mode === "coop";
    this.store
      .recordMatch({
        mode: lobby.mode, boss: lobby.boss, arena: lobby.arena, outcome: result.outcome, winnerTeam: result.winnerTeam, durationSec,
        players: roster.map((p) => ({
          userId: p.userId, hero: p.hero, team: p.team,
          won: coop ? result.outcome === "players" : result.winnerTeam != null && p.team === result.winnerTeam,
        })),
      })
      .catch((error) => console.error("[db] could not record match:", error.message));
  }

  onReturn(socket, ack) {
    const lobby = this.lobbyOf(socket.data.user.id);
    if (!lobby) return ack({ ok: true });
    if (lobby.state === "waiting") socket.emit("lobby:state", this.lobbyState(lobby));
    return ack({ ok: true });
  }

  onInput(socket, payload) {
    const lobby = this.lobbyOf(socket.data.user.id);
    if (!lobby || !lobby.runtime || lobby.runtime.ended || !payload || typeof payload !== "object") return;
    lobby.runtime.setInput(socket.data.user.id, payload.sequence, payload.input);
  }
}

module.exports = { Hub, MAX_PLAYERS };
