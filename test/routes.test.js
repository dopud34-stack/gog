"use strict";
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");
const shim = require("./helpers/express-shim");

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "express") return shim;
  return origLoad.call(this, request, ...rest);
};
const { createApi } = require("../server/routes");
const { Auth } = require("../server/auth");
const { MemoryStore } = require("../server/db/memory");
const { loadConfig } = require("../server/config");

async function setup(env = {}) {
  const config = { ...loadConfig({}), ...env };
  const store = new MemoryStore();
  await store.init();
  const auth = new Auth(store, config);
  await auth.init();
  const banned = [];
  const router = createApi({ store, auth, config, hub: { banUser: (id, r) => banned.push([id, r]) } });
  const call = (method, path, opts) => shim.request(router, method, "/" + path.replace(/^\//, ""), opts);
  return { store, auth, config, router, call, banned };
}
const PW = "correct-horse-battery";
let ipCounter = 0;
const fresh = () => ({ ip: `10.0.0.${++ipCounter}` });
const register = (ctx, username, extra = {}) => ctx.call("POST", "/auth/register", { body: { username, password: PW, ...extra }, ...fresh() });

test("register returns token + the user shape the client expects", async () => {
  const ctx = await setup();
  const r = await register(ctx, "Alice_1", { email: "a@b.co" });
  assert.equal(r.status, 201);
  assert.ok(r.body.token.length > 30);
  assert.deepEqual(Object.keys(r.body.user).sort(), ["avatarUrl", "id", "isAdmin", "username"]);
  assert.equal(r.body.user.isAdmin, false);
  const me = await ctx.call("GET", "/auth/me", { token: r.body.token });
  assert.equal(me.body.user.username, "Alice_1");
});

test("register validation and duplicate names (case-insensitive)", async () => {
  const ctx = await setup();
  assert.equal((await register(ctx, "ab")).status, 400);
  assert.equal((await register(ctx, "bad name!")).status, 400);
  assert.equal((await ctx.call("POST", "/auth/register", { body: { username: "Valid_1", password: "short" }, ...fresh() })).status, 400);
  assert.equal((await register(ctx, "Valid_1", { email: "not-an-email" })).status, 400);
  assert.equal((await register(ctx, "Valid_1")).status, 201);
  assert.equal((await register(ctx, "valid_1")).status, 409);
  assert.equal((await ctx.call("POST", "/auth/register", { body: null, ...fresh() })).status, 400);
});

test("passwords are hashed, never stored in clear", async () => {
  const ctx = await setup();
  await register(ctx, "Hashy_1");
  const user = await ctx.store.getUserByUsername("hashy_1");
  assert.match(user.passwordHash, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.ok(!user.passwordHash.includes(PW));
});

test("login: right password, wrong password, unknown user", async () => {
  const ctx = await setup();
  await register(ctx, "Bob_1");
  const ok = await ctx.call("POST", "/auth/login", { body: { username: "bob_1", password: PW }, ...fresh() });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.token);
  assert.equal((await ctx.call("POST", "/auth/login", { body: { username: "Bob_1", password: "wrong-password!" }, ...fresh() })).status, 401);
  assert.equal((await ctx.call("POST", "/auth/login", { body: { username: "ghost", password: PW }, ...fresh() })).status, 401);
  assert.equal((await ctx.call("POST", "/auth/login", { body: {}, ...fresh() })).status, 400);
});

test("logout invalidates the token", async () => {
  const ctx = await setup();
  const { body } = await register(ctx, "Carol_1");
  assert.equal((await ctx.call("POST", "/auth/logout", { token: body.token, body: {} })).status, 200);
  assert.equal((await ctx.call("GET", "/auth/me", { token: body.token })).status, 401);
  assert.equal((await ctx.call("GET", "/auth/me", {})).status, 401);
  assert.equal((await ctx.call("GET", "/auth/me", { token: "garbage" })).status, 401);
});

test("login is rate limited per IP+username", async () => {
  const ctx = await setup();
  await register(ctx, "Dave_1");
  let last;
  for (let i = 0; i < 25; i++) last = await ctx.call("POST", "/auth/login", { body: { username: "Dave_1", password: "nope-nope-nope" }, ip: "9.9.9.9" });
  assert.equal(last.status, 429);
});

test("admins by ADMIN_USERNAMES; only admins reach admin routes", async () => {
  const ctx = await setup({ adminUsernames: ["boss_1"] });
  const boss = (await register(ctx, "Boss_1")).body;
  const pleb = (await register(ctx, "Pleb_1")).body;
  assert.equal(boss.user.isAdmin, true);
  assert.equal((await ctx.call("GET", "/admin/reports", { token: pleb.token })).status, 403);
  assert.equal((await ctx.call("GET", "/admin/reports", {})).status, 401);
  assert.equal((await ctx.call("GET", "/admin/reports", { token: boss.token })).status, 200);
});

test("report -> admin sees it in the shape the panel renders -> ban/unban/resolve", async () => {
  const ctx = await setup({ adminUsernames: ["boss_1"] });
  const boss = (await register(ctx, "Boss_1")).body;
  const cheat = (await register(ctx, "Cheater_1")).body;
  const rep = (await register(ctx, "Reporter_1")).body;

  const bad = await ctx.call("POST", "/reports", { token: rep.token, body: { targetUserId: rep.user.id, category: "cheating", details: "me" } });
  assert.equal(bad.status, 400, "cannot report yourself");
  assert.equal((await ctx.call("POST", "/reports", { token: rep.token, body: { targetUserId: cheat.user.id, category: "nonsense", details: "abc" } })).status, 400);
  assert.equal((await ctx.call("POST", "/reports", { token: rep.token, body: { targetUserId: cheat.user.id, category: "cheating", details: "x" } })).status, 400);
  assert.equal((await ctx.call("POST", "/reports", { token: rep.token, body: { targetUserId: 9999, category: "cheating", details: "abc" } })).status, 404);
  assert.equal((await ctx.call("POST", "/reports", { token: rep.token, body: { targetUserId: cheat.user.id, category: "cheating", details: "Teleporting around" } })).status, 201);

  const list = (await ctx.call("GET", "/admin/reports", { token: boss.token })).body.reports;
  assert.equal(list.length, 1);
  const r = list[0];
  for (const key of ["id", "category", "details", "status", "created_at", "reported_id", "reported_username", "reported_banned_at", "reporter_username"]) assert.ok(key in r, key);
  assert.equal(r.reported_username, "Cheater_1");
  assert.equal(r.reporter_username, "Reporter_1");

  assert.equal((await ctx.call("POST", `/admin/users/${cheat.user.id}/ban`, { token: boss.token, body: { reason: "x" } })).status, 400);
  assert.equal((await ctx.call("POST", `/admin/users/${cheat.user.id}/ban`, { token: boss.token, body: { reason: "Report #1: cheating" } })).status, 200);
  assert.deepEqual(ctx.banned[0], [cheat.user.id, "Report #1: cheating"]);
  assert.equal((await ctx.call("GET", "/auth/me", { token: cheat.token })).status, 401, "sessions revoked");
  const login = await ctx.call("POST", "/auth/login", { body: { username: "Cheater_1", password: PW }, ...fresh() });
  assert.equal(login.status, 403);
  assert.match(login.body.error, /banned/i);
  assert.ok((await ctx.call("GET", "/admin/reports", { token: boss.token })).body.reports[0].reported_banned_at);

  assert.equal((await ctx.call("DELETE", `/admin/users/${cheat.user.id}/ban`, { token: boss.token })).status, 200);
  assert.equal((await ctx.call("POST", "/auth/login", { body: { username: "Cheater_1", password: PW }, ...fresh() })).status, 200);
  assert.equal((await ctx.call("POST", "/admin/reports/1/resolve", { token: boss.token, body: {} })).status, 200);
  assert.equal((await ctx.call("GET", "/admin/reports", { token: boss.token })).body.reports[0].status, "resolved");
  assert.equal((await ctx.call("POST", `/admin/users/${boss.user.id}/ban`, { token: boss.token, body: { reason: "oops oops" } })).status, 400, "cannot ban self");
});

test("stats and leaderboard", async () => {
  const ctx = await setup();
  const a = (await register(ctx, "Statty_1")).body;
  await ctx.store.recordMatch({ mode: "coop", boss: "art", outcome: "players", winnerTeam: 0, durationSec: 60, players: [{ userId: a.user.id, hero: "knight", team: 0, won: true }] });
  await ctx.store.recordMatch({ mode: "coop", boss: "art", outcome: "boss", winnerTeam: null, durationSec: 60, players: [{ userId: a.user.id, hero: "knight", team: 0, won: false }] });
  assert.deepEqual((await ctx.call("GET", "/stats/me", { token: a.token })).body.stats, { matches: 2, wins: 1, losses: 1 });
  const lb = (await ctx.call("GET", "/leaderboard", {})).body.leaderboard;
  assert.equal(lb[0].username, "Statty_1");
});

test("CrazyGames login (test mode) creates and reuses an account", async () => {
  const ctx = await setup({ crazyGamesTestMode: true });
  const body = { cgUserId: "cg-1", username: "CG Player!", avatarUrl: "https://img.example/a.png" };
  const first = await ctx.call("POST", "/auth/crazygames", { body, ...fresh() });
  assert.equal(first.status, 200);
  assert.equal(first.body.user.username, "CGPlayer");
  assert.equal(first.body.user.avatarUrl, "https://img.example/a.png");
  const second = await ctx.call("POST", "/auth/crazygames", { body, ...fresh() });
  assert.equal(second.body.user.id, first.body.user.id);
  // name collision gets a suffix
  const other = await ctx.call("POST", "/auth/crazygames", { body: { ...body, cgUserId: "cg-2" }, ...fresh() });
  assert.notEqual(other.body.user.username, "CGPlayer");
});

test("CrazyGames login without test mode rejects unsigned tokens", async () => {
  const ctx = await setup();
  const r = await ctx.call("POST", "/auth/crazygames", { body: { token: "a.b.c", cgUserId: "x", username: "x" }, ...fresh() });
  assert.equal(r.status, 401);
});

test("password accounts can be disabled", async () => {
  const ctx = await setup({ allowPasswordAccounts: false });
  assert.equal((await register(ctx, "Nope_1")).status, 403);
});

test("session secret is generated once and kept in the store", async () => {
  const ctx = await setup();
  const stored = await ctx.store.getSetting("session_secret");
  assert.ok(stored && stored.length >= 64);
  assert.equal(ctx.auth.secret, stored);
});
