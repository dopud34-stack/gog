"use strict";

/* A minimal in-process stand-in for the parts of Socket.IO that server/hub.js uses.
   It lets the tests drive the real hub + match runtime with simulated clients. */
class FakeIO {
  constructor() {
    this.middleware = [];
    this.connectionHandlers = [];
    this.rooms = new Map();
  }
  use(fn) { this.middleware.push(fn); }
  on(event, fn) { if (event === "connection") this.connectionHandlers.push(fn); }
  to(room) {
    return { emit: (event, ...args) => { for (const s of this.rooms.get(room) || []) s.emit(event, ...args); } };
  }
  emit(event, ...args) {
    const seen = new Set();
    for (const set of this.rooms.values()) for (const s of set) if (!seen.has(s)) { seen.add(s); s.emit(event, ...args); }
    for (const s of this.all || []) if (!seen.has(s)) s.emit(event, ...args);
  }
  close(cb) { if (cb) cb(); }

  /** Simulates a browser connecting with an auth token. Resolves to a client, or rejects with the middleware error. */
  async connect(token) {
    this.all = this.all || new Set();
    const client = new FakeClient();
    const socket = new FakeServerSocket(this, client, token);
    client.socket = socket;
    let failure = null;
    for (const mw of this.middleware) {
      await new Promise((resolve) => mw(socket, (err) => { if (err) failure = err; resolve(); }));
      if (failure) break;
    }
    if (failure) { client.connectError = failure; return client; }
    this.all.add(socket);
    for (const h of this.connectionHandlers) h(socket);
    client.connected = true;
    return client;
  }
}

class FakeServerSocket {
  constructor(io, client, token) {
    this.io = io;
    this.client = client;
    this.handshake = { auth: { token } };
    this.data = {};
    this.handlers = new Map();
    this.connected = true;
    this.rooms = new Set();
  }
  on(event, fn) { this.handlers.set(event, fn); }
  emit(event, ...args) { if (this.connected) this.client.receive(event, args); }
  join(room) {
    if (!this.io.rooms.has(room)) this.io.rooms.set(room, new Set());
    this.io.rooms.get(room).add(this);
    this.rooms.add(room);
  }
  leave(room) {
    const set = this.io.rooms.get(room);
    if (set) set.delete(this);
    this.rooms.delete(room);
  }
  disconnect() { this.client.drop("io server disconnect"); }
}

class FakeClient {
  constructor() {
    this.received = [];
    this.connected = false;
    this.connectError = null;
    this.waiters = [];
  }
  receive(event, args) {
    this.received.push({ event, args });
    this.waiters = this.waiters.filter((w) => {
      if (w.event === event && (!w.test || w.test(args[0]))) { w.resolve(args[0]); return false; }
      return true;
    });
  }
  /** Emit and get the server's ack back. */
  call(event, payload) {
    return new Promise((resolve) => {
      const handler = this.socket.handlers.get(event);
      if (!handler) return resolve({ ok: false, error: "no handler for " + event });
      if (payload === undefined) handler(resolve); else handler(payload, resolve);
    });
  }
  /** Fire-and-forget emit (no ack) */
  send(event, payload) {
    const handler = this.socket.handlers.get(event);
    if (handler) handler(payload);
    return new Promise((resolve) => setImmediate(resolve)); // server handlers run on a microtask
  }
  of(event) { return this.received.filter((r) => r.event === event).map((r) => r.args[0]); }
  last(event) { const list = this.of(event); return list[list.length - 1]; }
  clear() { this.received.length = 0; }
  waitFor(event, test, ms = 2000) {
    const existing = this.received.find((r) => r.event === event && (!test || test(r.args[0])));
    if (existing) return Promise.resolve(existing.args[0]);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout waiting for " + event)), ms);
      this.waiters.push({ event, test, resolve: (v) => { clearTimeout(t); resolve(v); } });
    });
  }
  /** Network drop */
  drop(reason = "transport close") {
    if (!this.connected && !this.socket.connected) return;
    this.connected = false;
    this.socket.connected = false;
    this.io_dropped = reason;
    this.socket.io.all && this.socket.io.all.delete(this.socket);
    for (const set of this.socket.io.rooms.values()) set.delete(this.socket);
    const h = this.socket.handlers.get("disconnect");
    if (h) h(reason);
  }
}

module.exports = { FakeIO, FakeClient };
