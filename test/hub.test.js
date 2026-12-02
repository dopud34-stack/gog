"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { FakeIO } = require("./helpers/fake-io");
const { MemoryStore } = require("../server/db/memory");
const { Auth } = require("../server/auth");
const { Hub } = require("../server/hub");
const { loadConfig } = require("../server/config");

async function setup(overrides = {}) {
  const config = { ...loadConfig({}), startDelayMs: 5, countdownSeconds: 0, lobbyGraceMs: 30, ...overrides };
  const store = new MemoryStore();
  await store.init();
  const auth = new Auth(store, config);
  await auth.init();
  const io = new FakeIO();
  const hub = new Hub({ io, store, auth, config, autoTick: false });
  hub.attach();
  const tokens = {};
  const connect = async (name) => {
    if (!tokens[name]) {
      const user = await store.createUser({ username: name, passwordHash: "x" });
      tokens[name] = { token: await auth.issueSession(user), user };
    }
    const client = await io.connect(tokens[name].token);
    client.user = tokens[name].user;
    return client;
  };
  return { config, store, auth, io, hub, connect, tokens, done: () => hub.shutdown() };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const calm = (rt) => { rt.match.boss.cooldown = 1e9; };

async function startCoop(ctx, names = ["alice", "bob"]) {
  const clients = [];
  for (const n of names) clients.push(await ctx.connect(n));
  const create = await clients[0].call("lobby:create", { mode: "coop", hero: "knight", isPrivate: false });
  assert.ok(create.ok, create.error);
  const code = create.lobby.code;
  for (const c of clients.slice(1)) assert.ok((await c.call("lobby:join", { code, hero: "wizard" })).ok);
  for (const c of clients) assert.ok((await c.call("lobby:ready", { ready: true })).ok);
  const start = await clients[0].call("lobby:start");
  assert.ok(start.ok, start.error);
  for (const c of clients) await c.waitFor("match:init");
  const lobby = ctx.hub.lobbies.get(code);
  if (lobby.runtime && lobby.runtime.match.boss) calm(lobby.runtime);
  return { clients, code, lobby };
}

test("socket auth: bad or missing token is rejected with AUTH_REQUIRED", async () => {
  const ctx = await setup();
  const c = await ctx.io.connect("nope");
  assert.equal(c.connectError.message, "AUTH_REQUIRED");
  const d = await ctx.io.connect(undefined);
  assert.equal(d.connectError.message, "AUTH_REQUIRED");
  ctx.done();
});

test("create lobby returns the state shape the client renders", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const res = await a.call("lobby:create", { mode: "pvp", hero: "ronin", isPrivate: false });
  assert.ok(res.ok);
  const l = res.lobby;
  assert.match(l.code, /^[A-Z0-9]{6}$/);
  assert.equal(l.mode, "pvp");
  assert.equal(l.hostUserId, a.user.id);
  assert.equal(l.maxPlayers, 4);
  assert.equal(l.canStart, false);
  assert.equal(l.players.length, 1);
  assert.deepEqual(Object.keys(l.players[0]).sort(), ["avatarUrl", "hero", "id", "isHost", "ping", "ready", "slot", "team", "username"]);
  assert.equal(l.players[0].hero, "ronin");
  ctx.done();
});

test("directory lists public lobbies only", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  await a.call("lobby:create", { mode: "coop", hero: "knight", isPrivate: false });
  await b.call("lobby:create", { mode: "coop", hero: "knight", isPrivate: true });
  const list = await (await ctx.connect("carol")).call("lobby:list:request");
  assert.equal(list.lobbies.length, 1);
  assert.equal(list.lobbies[0].hostName, "alice");
  assert.deepEqual(Object.keys(list.lobbies[0]).sort(), ["code", "hostName", "locked", "maxPlayers", "mode", "playerCount"]);
  ctx.done();
});

test("join rules: wrong code, full lobby, case-insensitive code", async () => {
  const ctx = await setup();
  const names = ["a1", "a2", "a3", "a4", "a5"];
  const cs = [];
  for (const n of names) cs.push(await ctx.connect(n));
  const { lobby } = await cs[0].call("lobby:create", { mode: "coop", hero: "knight" });
  assert.equal((await cs[1].call("lobby:join", { code: "ZZZZZZ" })).error, "Lobby not found.");
  assert.ok((await cs[1].call("lobby:join", { code: lobby.code.toLowerCase(), hero: "shadow" })).ok);
  assert.ok((await cs[2].call("lobby:join", { code: lobby.code })).ok);
  assert.ok((await cs[3].call("lobby:join", { code: lobby.code })).ok);
  const full = await cs[4].call("lobby:join", { code: lobby.code });
  assert.equal(full.ok, false);
  assert.match(full.error, /full/i);
  ctx.done();
});

test("start rules: needs 2 players, everyone ready, host only; pvp needs both teams", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  const { lobby } = await a.call("lobby:create", { mode: "coop", hero: "knight" });
  await a.call("lobby:ready", { ready: true });
  assert.match((await a.call("lobby:start")).error, /2 knights/);
  await b.call("lobby:join", { code: lobby.code });
  assert.match((await a.call("lobby:start")).error, /ready/i);
  await a.call("lobby:ready", { ready: true });
  await b.call("lobby:ready", { ready: true });
  assert.match((await b.call("lobby:start")).error, /host/i);
  // pvp: put both on the same team
  await a.call("lobby:settings", { mode: "pvp" });
  assert.equal(ctx.hub.lobbies.get(lobby.code).players.get(a.user.id).ready, false, "mode change clears ready");
  await a.call("lobby:ready", { ready: true });
  await b.call("lobby:ready", { ready: true });
  await b.call("lobby:team", { team: 0 });
  await b.call("lobby:ready", { ready: true });
  await a.call("lobby:team", { team: 0 });
  await a.call("lobby:ready", { ready: true });
  assert.match((await a.call("lobby:start")).error, /both teams/i);
  ctx.done();
});

test("settings: host can pick boss/arena and privacy, others cannot, bad values rejected", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  const { lobby } = await a.call("lobby:create", { mode: "coop", hero: "knight" });
  await b.call("lobby:join", { code: lobby.code });
  assert.equal((await b.call("lobby:settings", { boss: "art" })).ok, false);
  assert.ok((await a.call("lobby:settings", { boss: "spire" })).ok);
  assert.equal(a.last("lobby:state").boss, "spire");
  assert.equal((await a.call("lobby:settings", { boss: "hax" })).ok, false);
  assert.ok((await a.call("lobby:settings", { isPrivate: true })).ok);
  assert.equal(a.last("lobby:state").isPrivate, true);
  assert.ok((await a.call("lobby:hero", { hero: "stormbound" })).ok);
  assert.equal((await a.call("lobby:hero", { hero: "nope" })).ok, false);
  ctx.done();
});

test("kick and leave: host can kick, kicked player is told, host migrates", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  const c = await ctx.connect("carol");
  const { lobby } = await a.call("lobby:create", { mode: "coop", hero: "knight" });
  await b.call("lobby:join", { code: lobby.code });
  await c.call("lobby:join", { code: lobby.code });
  assert.equal((await b.call("lobby:kick", { userId: c.user.id })).ok, false);
  assert.ok((await a.call("lobby:kick", { userId: c.user.id })).ok);
  assert.ok(c.last("lobby:kicked").message);
  assert.equal(ctx.hub.lobbies.get(lobby.code).players.size, 2);
  await a.call("lobby:leave");
  assert.equal(ctx.hub.lobbies.get(lobby.code).hostUserId, b.user.id);
  await b.call("lobby:leave");
  assert.equal(ctx.hub.lobbies.size, 0);
  ctx.done();
});

test("full co-op flow: start, init payload, snapshots, input, win, stats, return to lobby", async () => {
  const ctx = await setup();
  const { clients, lobby } = await startCoop(ctx);
  const [a, b] = clients;
  assert.ok(a.last("lobby:starting"));
  const initA = a.last("match:init");
  const initB = b.last("match:init");
  assert.equal(initA.mode, "coop");
  assert.equal(initA.localSlot, 0);
  assert.equal(initB.localSlot, 1);
  assert.equal(initA.players.length, 2);
  assert.deepEqual(initA.players.map((p) => p.hero), ["knight", "wizard"]);
  const rt = lobby.runtime;
  assert.ok(rt);

  rt.advance(1);
  const snap = a.last("match:snapshot");
  assert.ok(snap && snap.players.length === 2 && snap.boss);

  // player a attacks the boss
  rt.match.boss.x = rt.match.player(0).x + 100;
  rt.match.boss.state = "idle";
  rt.match.boss.cooldown = 1e9;
  await a.send("match:input", { sequence: 7, input: { attack: true } });
  rt.advance(0.2);
  assert.ok(rt.match.boss.hp < rt.match.boss.maxHp);
  assert.equal(a.last("match:snapshot").players[0].lastProcessedInput, 7);

  // finish the boss
  rt.match.boss.hp = 1;
  await a.send("match:input", { sequence: 8, input: {} });
  rt.advance(0.3);
  await a.send("match:input", { sequence: 9, input: { attack: true } });
  rt.advance(0.3);
  rt.advance(3);
  const end = await a.waitFor("match:end");
  assert.equal(end.outcome, "players");
  assert.equal((await b.waitFor("match:end")).outcome, "players");

  await sleep(10);
  const stats = await ctx.store.getStats(a.user.id);
  assert.equal(stats.matches, 1);
  assert.equal(stats.wins, 1);

  // back in the waiting room
  assert.equal(ctx.hub.lobbies.get(lobby.code).state, "waiting");
  a.clear();
  await a.send("match:return");
  assert.equal(a.last("lobby:state").state, "waiting");
  assert.equal(a.last("lobby:state").players.every((p) => !p.ready), true);
  ctx.done();
});

test("pvp match: teams, win by elimination, forfeits recorded as losses", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  const { lobby } = await a.call("lobby:create", { mode: "pvp", hero: "knight" });
  await b.call("lobby:join", { code: lobby.code, hero: "ronin" });
  await a.call("lobby:ready", { ready: true });
  await b.call("lobby:ready", { ready: true });
  assert.ok((await a.call("lobby:start")).ok);
  await a.waitFor("match:init");
  const init = a.last("match:init");
  assert.equal(init.mode, "pvp");
  assert.deepEqual(init.players.map((p) => p.team), [0, 1]);
  const rt = ctx.hub.lobbies.get(lobby.code).runtime;
  rt.advance(0.5);
  assert.equal(a.last("match:snapshot").boss, null);
  rt.match.hurtPlayer(rt.match.player(1), 9999, 0, {});
  rt.advance(2.5);
  const end = await a.waitFor("match:end");
  assert.equal(end.winnerTeam, 0);
  await sleep(10);
  assert.equal((await ctx.store.getStats(a.user.id)).wins, 1);
  assert.equal((await ctx.store.getStats(b.user.id)).wins, 0);
  ctx.done();
});

test("disconnect: slot is reserved, reconnect restores it with a fresh match:init", async () => {
  const ctx = await setup();
  const { clients, lobby } = await startCoop(ctx);
  const [a, b] = clients;
  const rt = lobby.runtime;
  b.drop();
  assert.equal(rt.match.player(1).connected, false);
  const presence = a.last("match:presence");
  assert.equal(presence.connected, false);
  assert.equal(presence.username, "bob");
  rt.advance(10);
  assert.ok(Math.abs(a.last("match:snapshot").players[1].reconnectRemaining - 20000) < 500);

  const b2 = await ctx.connect("bob");
  const init = b2.last("match:init");
  assert.ok(init, "gets match:init again");
  assert.equal(init.localSlot, 1);
  assert.equal(rt.match.player(1).connected, true);
  assert.equal(a.last("match:presence").connected, true);
  await b2.send("match:input", { sequence: 1, input: { right: true } });
  rt.advance(0.5);
  assert.ok(rt.match.player(1).x > 530);
  ctx.done();
});

test("disconnect for 30s: co-op continues without them, they are told when they return", async () => {
  const ctx = await setup();
  const { clients, lobby } = await startCoop(ctx, ["alice", "bob", "carol"]);
  const [a, b] = clients;
  const rt = lobby.runtime;
  b.drop();
  rt.advance(31);
  const expiredPresence = a.of("match:presence").find((p) => p.expired);
  assert.ok(expiredPresence);
  assert.equal(expiredPresence.username, "bob");
  assert.equal(rt.ended, false, "co-op keeps going");
  assert.equal(rt.match.player(1).forfeited, true);
  const b2 = await ctx.connect("bob");
  assert.ok(b2.last("match:resume-expired"));
  assert.equal(b2.last("match:init"), undefined);
  ctx.done();
});

test("disconnect for 30s in pvp: the team forfeits", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  const { lobby } = await a.call("lobby:create", { mode: "pvp", hero: "knight" });
  await b.call("lobby:join", { code: lobby.code });
  await a.call("lobby:ready", { ready: true });
  await b.call("lobby:ready", { ready: true });
  await a.call("lobby:start");
  await a.waitFor("match:init");
  const rt = ctx.hub.lobbies.get(lobby.code).runtime;
  b.drop();
  rt.advance(31);
  const end = a.last("match:end");
  assert.equal(end.outcome, "forfeit");
  assert.equal(end.winnerTeam, 0);
  ctx.done();
});

test("leaving mid-match forfeits immediately (pvp) and removes the player", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  const { lobby } = await a.call("lobby:create", { mode: "pvp", hero: "knight" });
  await b.call("lobby:join", { code: lobby.code });
  await a.call("lobby:ready", { ready: true });
  await b.call("lobby:ready", { ready: true });
  await a.call("lobby:start");
  await a.waitFor("match:init");
  await b.call("lobby:leave");
  assert.equal(a.last("match:end").winnerTeam, 0);
  assert.equal(ctx.hub.lobbyOf(b.user.id), null);
  ctx.done();
});

test("waiting-room disconnect: grace period then removal; reconnect inside grace keeps the seat", async () => {
  const ctx = await setup({ lobbyGraceMs: 60 });
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  const { lobby } = await a.call("lobby:create", { mode: "coop", hero: "knight" });
  await b.call("lobby:join", { code: lobby.code });
  b.drop();
  assert.equal(ctx.hub.lobbies.get(lobby.code).players.size, 2);
  const b2 = await ctx.connect("bob");
  assert.equal(b2.last("lobby:state").players.length, 2);
  await sleep(100);
  assert.equal(ctx.hub.lobbies.get(lobby.code).players.size, 2, "still seated");
  b2.drop();
  await sleep(120);
  assert.equal(ctx.hub.lobbies.get(lobby.code).players.size, 1, "removed after grace");
  ctx.done();
});

test("second login replaces the first connection", async () => {
  const ctx = await setup();
  const a1 = await ctx.connect("alice");
  const a2 = await ctx.connect("alice");
  assert.equal(a1.connected, false);
  assert.equal(a2.connected, true);
  ctx.done();
});

test("banned users are told and disconnected, and removed from their lobby", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  const b = await ctx.connect("bob");
  const { lobby } = await a.call("lobby:create", { mode: "coop", hero: "knight" });
  await b.call("lobby:join", { code: lobby.code });
  ctx.hub.banUser(b.user.id, "cheating");
  assert.equal(b.last("account:banned").reason, "cheating");
  assert.equal(b.connected, false);
  assert.equal(ctx.hub.lobbies.get(lobby.code).players.size, 1);
  await ctx.store.banUser(a.user.id, "x");
  const again = await ctx.connect("alice");
  assert.ok(again.last("account:banned"));
  ctx.done();
});

test("rate limiting drops floods and warns the client", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  let rejected = 0;
  for (let i = 0; i < 200; i++) {
    const r = await a.call("lobby:list:request");
    if (!r.ok) rejected++;
  }
  assert.ok(rejected > 100);
  assert.ok(a.last("security:warning"));
  ctx.done();
});

test("garbage payloads never crash the hub", async () => {
  const ctx = await setup();
  const a = await ctx.connect("alice");
  await a.call("lobby:create", null);
  for (const [event, payload] of [["lobby:join", 5], ["lobby:kick", "x"], ["lobby:team", []], ["lobby:settings", "no"], ["lobby:hero", null], ["lobby:ready", 7]]) {
    const r = await a.call(event, payload);
    assert.ok(r === undefined || typeof r === "object");
  }
  await a.send("match:input", null);
  await a.send("match:input", "zzz");
  await a.send("presence:ping", "abc");
  ctx.done();
});
