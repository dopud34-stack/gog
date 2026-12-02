"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { Match } = require("../server/sim/match");
const D = require("../server/sim/data");

const players = (heroes, teams) =>
  heroes.map((hero, i) => ({ slot: i, userId: i + 1, username: "P" + i, hero, team: teams ? teams[i] : 0 }));
const run = (m, seconds, dt = 1 / 60) => {
  for (let t = 0; t < seconds; t += dt) m.tick(dt);
};
const press = (m, slot, action, seq = 1) => {
  m.setInput(slot, seq, { [action]: true });
};
const release = (m, slot, seq = 2) => m.setInput(slot, seq, {});
const quickMatch = (cfg) => new Match(cfg, { countdown: 0, rng: () => 0.1 });

test("snapshot shape matches what the client reads", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "wizard"]) });
  run(m, 0.2);
  const s = m.snapshot();
  assert.equal(s.players.length, 2);
  for (const key of ["slot", "x", "y", "vx", "vy", "face", "hp", "maxHp", "stamina", "maxStamina", "flasks", "state", "stateT", "invuln",
    "skill1Cooldown", "skill2Cooldown", "buffT", "reviveProgress", "act", "actSeq", "combo", "dodgeDir", "lastProcessedInput", "connected"])
    assert.ok(key in s.players[0], key);
  for (const key of ["x", "y", "face", "hp", "maxHp", "state", "stateT", "attack", "atkSeq", "atkHit", "atkDur", "phase", "targetSlot", "moving"])
    assert.ok(key in s.boss, key);
  assert.ok(Array.isArray(s.projectiles) && Array.isArray(s.hazards) && Array.isArray(s.events));
});

test("countdown freezes the fight", () => {
  const m = new Match({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) }, { countdown: 3 });
  m.setInput(0, 1, { attack: true });
  run(m, 1);
  assert.ok(m.snapshot().countdown > 1.9);
  assert.equal(m.player(0).actSeq, 0);
  assert.equal(m.boss.atkSeq, 0);
});

test("knight combo damages the boss and advances combo index", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  m.boss.x = m.player(0).x + 100;
  m.boss.cooldown = 99;
  press(m, 0, "attack", 1);
  run(m, 0.05);
  release(m, 0, 2);
  assert.ok(m.boss.hp < m.boss.maxHp);
  const seq1 = m.player(0).actSeq;
  run(m, 0.3);
  press(m, 0, "attack", 3);
  run(m, 0.1);
  assert.equal(m.player(0).combo, 1);
  assert.ok(m.player(0).actSeq > seq1);
  assert.equal(m.player(0).lastProcessedInput, 3);
});

test("stamina is spent and regenerates", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  m.boss.cooldown = 99;
  press(m, 0, "attack");
  run(m, 0.05);
  const spent = m.player(0).stamina;
  assert.ok(spent < 140);
  release(m, 0);
  run(m, 3);
  assert.ok(m.player(0).stamina > spent);
});

test("skill cooldowns start after use and block reuse", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  m.boss.cooldown = 99;
  press(m, 0, "skill1", 1);
  run(m, 0.1);
  assert.ok(m.player(0).skill1Cooldown > 29);
  const seq = m.player(0).actSeq;
  release(m, 0, 2);
  run(m, 1);
  press(m, 0, "skill1", 3);
  run(m, 0.2);
  assert.equal(m.player(0).actSeq, seq);
});

test("projectiles fly and hit the boss", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["shadow", "knight"]) });
  m.boss.x = 900;
  m.boss.cooldown = 99;
  press(m, 0, "attack");
  run(m, 0.12);
  assert.ok(m.projectiles.length >= 1);
  release(m, 0);
  run(m, 1);
  assert.ok(m.boss.hp < m.boss.maxHp);
});

test("boss attacks hurt players, and block reduces damage", () => {
  const a = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  const b = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  for (const m of [a, b]) {
    m.boss.x = m.player(0).x + 150;
    m.player(1).x = 1700;
    m.boss.cooldown = 0;
    m.rng = () => 0.1;
  }
  b.setInput(0, 1, { block: true });
  run(a, 2.5);
  run(b, 2.5);
  assert.ok(a.player(0).hp < 500, "unblocked took damage");
  assert.ok(b.player(0).hp < 500 && b.player(0).hp > a.player(0).hp, "blocked took less damage");
});

test("parry negates a boss hit", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  const p = m.player(0);
  m._startAction(p, "parry");
  m.tick(1 / 60);
  const result = m.hurtPlayer(p, 100, p.x + 50, {});
  assert.equal(result, "parried");
  assert.equal(p.hp, 500);
  assert.ok(m.events.some((e) => e.k === "parry"));
});

test("dodge grants i-frames", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  const p = m.player(0);
  m.setInput(0, 1, { dodge: true, right: true });
  run(m, 0.05);
  assert.ok(p.invuln > 0);
  assert.equal(m.hurtPlayer(p, 100, 0, {}), "ignored");
  assert.ok(p.x > 420);
});

test("dead players can be revived by a teammate holding block", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  m.boss.cooldown = 999;
  m.hurtPlayer(m.player(1), 9999, 0, { heavy: true });
  assert.equal(m.player(1).state, "dead");
  m.player(0).x = m.player(1).x - 40;
  m.setInput(0, 1, { block: true });
  run(m, 1.2);
  assert.ok(m.player(1).reviveProgress > 0.5);
  run(m, 1.6);
  assert.equal(m.player(1).state, "free");
  assert.ok(m.player(1).hp > 0);
});

test("co-op ends with a win when the boss dies", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  m.boss.cooldown = 999;
  m.boss.hp = 50;
  m.boss.x = m.player(0).x + 90;
  press(m, 0, "attack");
  run(m, 0.2);
  assert.equal(m.boss.state, "dead");
  run(m, 3);
  assert.equal(m.ended, true);
  assert.equal(m.result.outcome, "players");
});

test("co-op ends with a loss when every knight is down", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  m.boss.cooldown = 999;
  for (const p of m.players) m.hurtPlayer(p, 9999, 0, { heavy: true });
  run(m, 2);
  assert.equal(m.ended, true);
  assert.equal(m.result.outcome, "boss");
});

test("volturus revives once, other bosses do not", () => {
  const v = quickMatch({ mode: "coop", boss: "volturus", players: players(["knight", "knight"]) });
  v.boss.cooldown = 999;
  v.boss.x = v.player(0).x + 90;
  v.boss.hp = 10;
  press(v, 0, "attack");
  run(v, 0.2);
  assert.equal(v.boss.state, "revive");
  run(v, 4.2);
  assert.equal(v.boss.state, "idle");
  assert.equal(v.boss.phase, 2);
  assert.equal(v.boss.revived, true);
});

test("boss hp scales with party size", () => {
  const two = quickMatch({ mode: "coop", boss: "art", players: players(["knight", "knight"]) });
  const four = quickMatch({ mode: "coop", boss: "art", players: players(["knight", "knight", "knight", "knight"]) });
  assert.equal(two.boss.maxHp, D.BOSSES.art.hp);
  assert.ok(four.boss.maxHp > two.boss.maxHp);
});

test("boss fights back on its own, ends the match cleanly, and every snapshot serialises", () => {
  let seed = 12345;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const m = new Match({ mode: "coop", boss: "spire", players: players(["knight", "wizard", "killnux"]) }, { countdown: 0, rng });
  for (let i = 0; i < 60 * 60 && !m.ended; i++) {
    m.tick(1 / 60);
    if (i % 3 === 0) JSON.stringify(m.snapshot());
  }
  const s = m.snapshot();
  assert.ok(s.boss.atkSeq >= 2, "boss attacked");
  assert.ok(s.players.some((p) => p.hp < p.maxHp), "players took damage");
  if (m.ended) assert.equal(m.result.outcome, "boss");
});

test("pvp: enemies take (scaled) damage, allies do not, last team standing wins", () => {
  const m = quickMatch({ mode: "pvp", arena: "art", players: players(["knight", "knight", "knight"], [0, 1, 0]) });
  assert.equal(m.boss, null);
  const [a, enemy, ally] = m.players;
  enemy.x = a.x + 80;
  ally.x = a.x + 60;
  press(m, 0, "attack");
  run(m, 0.1);
  assert.ok(enemy.hp < enemy.maxHp, "enemy hurt");
  assert.equal(ally.hp, ally.maxHp, "ally untouched");
  assert.ok(enemy.maxHp - enemy.hp <= 90, "pvp damage is scaled down");
  release(m, 0);
  run(m, 0.8);
  m.hurtPlayer(enemy, 9999, 0, {});
  run(m, 2);
  assert.equal(m.ended, true);
  assert.equal(m.result.winnerTeam, 0);
});

test("pvp: spawn sides follow teams", () => {
  const m = quickMatch({ mode: "pvp", arena: "art", players: players(["knight", "knight"], [0, 1]) });
  assert.ok(m.player(0).x < m.player(1).x);
  assert.equal(m.player(1).face, -1);
});

test("forfeit kills the player and can decide a pvp match", () => {
  const m = quickMatch({ mode: "pvp", arena: "art", players: players(["knight", "knight"], [0, 1]) });
  m.forfeit(1);
  run(m, 2);
  assert.equal(m.ended, true);
  assert.equal(m.result.winnerTeam, 0);
});

test("every hero can use every action without throwing", () => {
  for (const hero of D.HERO_IDS) {
    const m = quickMatch({ mode: "coop", boss: "sentinel", players: players([hero, "knight"]) });
    m.boss.cooldown = 999;
    m.boss.x = m.player(0).x + 110;
    for (const action of ["attack", "attack", "parry", "dodge", "skill1", "skill2", "heal", "block", "jump"]) {
      m.player(0).hp = 200;
      m.player(0).stamina = m.player(0).maxStamina;
      press(m, 0, action);
      run(m, 0.3);
      release(m, 0);
      run(m, 1.5);
    }
    const s = m.snapshot();
    assert.ok(Number.isFinite(s.players[0].x) && Number.isFinite(s.players[0].hp), hero);
  }
});

test("inputs from garbage are ignored safely", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  m.setInput(0, "abc", { attack: "yes", left: 1, nope: true });
  m.setInput(9, 1, null);
  m.setInput(0, 1, null);
  run(m, 0.5);
  assert.equal(m.player(0).actSeq, 0);
});

test("a disconnected player's input is cleared", () => {
  const m = quickMatch({ mode: "coop", boss: "sentinel", players: players(["knight", "knight"]) });
  m.setInput(0, 1, { right: true });
  m.setPresence(0, { connected: false, reconnectRemaining: 30000 });
  const x = m.player(0).x;
  run(m, 1);
  assert.ok(Math.abs(m.player(0).x - x) < 5);
  assert.equal(m.snapshot().players[0].reconnectRemaining, 30000);
});
