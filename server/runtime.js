"use strict";

const { Match } = require("./sim/match");

const STEP = 1 / 60;
const SNAPSHOT_EVERY = 3; // 60 Hz sim, 20 Hz snapshots
const RECONNECT_MS = 30000;

/** Runs one online match for one lobby and talks to its sockets. */
class MatchRuntime {
  constructor({ lobby, io, room, config, onEnd, autoTick = true }) {
    this.lobby = lobby;
    this.io = io;
    this.room = room;
    this.config = config;
    this.onEnd = onEnd;
    this.autoTick = autoTick;
    this.ended = false;
    this.members = new Map(); // userId -> { slot, username, socket, connected, reconnectLeftMs }
    this.timer = null;
    this.accumulator = 0;
    this.lastTime = 0;
    this.ticks = 0;
    this.startedAt = Date.now();

    const roster = [...lobby.players.values()].sort((a, b) => a.slot - b.slot);
    this.roster = roster.map((p) => ({
      slot: p.slot, userId: p.id, username: p.username, avatarUrl: p.avatarUrl || null, hero: p.hero, team: lobby.mode === "pvp" ? p.team : 0,
    }));
    this.match = new Match({ mode: lobby.mode, boss: lobby.boss, arena: lobby.arena, players: this.roster }, { countdown: config.countdownSeconds });
    for (const p of roster) {
      this.members.set(p.id, { slot: p.slot, username: p.username, socket: null, connected: false, reconnectLeftMs: 0, expired: false });
      this.match.setPing(p.slot, p.ping);
    }
  }

  initPayload(userId) {
    const member = this.members.get(userId);
    return {
      mode: this.lobby.mode,
      boss: this.lobby.boss,
      arena: this.lobby.arena,
      localSlot: member ? member.slot : 0,
      players: this.roster.map((p) => ({ slot: p.slot, userId: p.userId, username: p.username, avatarUrl: p.avatarUrl, hero: p.hero, team: p.team })),
    };
  }

  start(sockets) {
    for (const [userId, member] of this.members) {
      const socket = sockets.get(userId);
      if (socket && socket.connected !== false) this.attach(userId, socket, false);
      else this.markDisconnected(userId, false);
    }
    this.lastTime = Date.now();
    if (this.autoTick) this.timer = setInterval(() => this.loop(), 1000 / 60);
  }

  attach(userId, socket, announce = true) {
    const member = this.members.get(userId);
    if (!member || member.expired || this.ended) return false;
    member.socket = socket;
    member.connected = true;
    member.reconnectLeftMs = 0;
    this.match.setPresence(member.slot, { connected: true });
    if (typeof socket.join === "function") socket.join(this.room);
    socket.emit("match:init", this.initPayload(userId));
    if (announce) this.io.to(this.room).emit("match:presence", { username: member.username, slot: member.slot, connected: true, mode: this.lobby.mode });
    return true;
  }

  markDisconnected(userId, announce = true) {
    const member = this.members.get(userId);
    if (!member || member.expired || this.ended) return;
    member.connected = false;
    member.socket = null;
    member.reconnectLeftMs = RECONNECT_MS;
    this.match.setPresence(member.slot, { connected: false, reconnectRemaining: member.reconnectLeftMs });
    if (announce) this.io.to(this.room).emit("match:presence", { username: member.username, slot: member.slot, connected: false, mode: this.lobby.mode });
  }

  setInput(userId, sequence, input) {
    const member = this.members.get(userId);
    if (!member || !member.connected || this.ended) return;
    this.match.setInput(member.slot, sequence, input);
  }

  setPing(userId, ms) {
    const member = this.members.get(userId);
    if (member) this.match.setPing(member.slot, ms);
  }

  /** The player left the match for good (leave button, kicked, banned, or reconnect window expired). */
  forfeitUser(userId, expired = false) {
    const member = this.members.get(userId);
    if (!member || member.expired || this.ended) return;
    member.expired = true;
    member.connected = false;
    member.socket = null;
    member.reconnectLeftMs = 0;
    this.match.forfeit(member.slot);
    this.io.to(this.room).emit("match:presence", {
      username: member.username, slot: member.slot, connected: false, expired: true, mode: this.lobby.mode,
    });
    if (this.lobby.mode === "pvp") {
      const team = this.match.player(member.slot).team;
      this.finish({ outcome: "forfeit", winnerTeam: team === 0 ? 1 : 0 });
    } else if (![...this.members.values()].some((m) => !m.expired)) this.finish({ outcome: "abandoned", winnerTeam: null });
  }

  loop() {
    const now = Date.now();
    const dt = Math.min(0.25, (now - this.lastTime) / 1000);
    this.lastTime = now;
    this.advance(dt, 8);
  }

  /** Advances the simulation by `seconds` (called by the timer, or directly by tests). */
  advance(seconds, maxSteps = Infinity) {
    if (this.ended) return;
    this.accumulator += seconds;
    let steps = 0;
    while (this.accumulator >= STEP && steps < maxSteps) {
      this.accumulator -= STEP;
      steps++;
      this.step();
      if (this.ended) return;
    }
    if (steps === maxSteps) this.accumulator = 0;
  }

  step() {
    this.ticks++;
    for (const [userId, member] of this.members) {
      if (member.connected || member.expired) continue;
      member.reconnectLeftMs -= STEP * 1000;
      if (member.reconnectLeftMs <= 0) {
        this.forfeitUser(userId, true);
        if (this.ended) return;
      } else this.match.setPresence(member.slot, { connected: false, reconnectRemaining: member.reconnectLeftMs });
    }
    this.match.tick(STEP);
    if (this.ticks % SNAPSHOT_EVERY === 0) this.io.to(this.room).emit("match:snapshot", this.match.snapshot());
    if (this.match.ended) this.finish(this.match.result);
  }

  finish(result) {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.timer);
    this.timer = null;
    // Send one last snapshot so every client sees the final state before the result screen.
    this.io.to(this.room).emit("match:snapshot", this.match.snapshot());
    this.io.to(this.room).emit("match:end", { mode: this.lobby.mode, outcome: result.outcome, winnerTeam: result.winnerTeam });
    const durationSec = (Date.now() - this.startedAt) / 1000;
    if (this.onEnd) this.onEnd(result, durationSec);
  }

  stop() {
    this.ended = true;
    clearInterval(this.timer);
    this.timer = null;
  }
}

module.exports = { MatchRuntime, RECONNECT_MS, STEP };
