"use strict";

const D = require("./data");
const { GROUND, X_MIN, X_MAX } = D;

const ACTIONS = ["left", "right", "down", "block", "jump", "attack", "parry", "dodge", "heal", "skill1", "skill2"];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, n = 1) => {
  const k = 10 ** n;
  return Math.round(v * k) / k;
};

class Match {
  /**
   * cfg: { mode: "coop"|"pvp", boss, arena, players: [{ slot, userId, username, avatarUrl, hero, team }] }
   * opts: { rng, countdown }
   */
  constructor(cfg, opts = {}) {
    this.rng = opts.rng || Math.random;
    this.mode = cfg.mode === "pvp" ? "pvp" : "coop";
    this.bossId = D.BOSSES[cfg.boss] ? cfg.boss : "sentinel";
    this.arena = D.BOSSES[cfg.arena] ? cfg.arena : "sentinel";
    this.time = 0;
    this.countdown = opts.countdown == null ? 3 : opts.countdown;
    this.projectiles = [];
    this.hazards = [];
    this.events = [];
    this.nextId = 1;
    this.nextEventId = 1;
    this.ended = false;
    this.result = null;
    this.endTimer = null;

    const count = cfg.players.length;
    this.players = cfg.players.map((entry, index) => this._makePlayer(entry, index, count));
    if (this.mode === "pvp") {
      const seen = [0, 0];
      for (const p of this.players) p.x += (p.team === 0 ? -1 : 1) * 90 * seen[p.team]++;
    }
    this.boss = this.mode === "coop" ? this._makeBoss(count) : null;
  }

  /* ------------------------------ setup ------------------------------ */

  _makePlayer(entry, index, count) {
    const hero = D.HEROES[entry.hero] ? entry.hero : "knight";
    const def = D.HEROES[hero];
    const team = this.mode === "coop" ? 0 : entry.team === 1 ? 1 : 0;
    const x = this.mode === "coop" ? 420 + index * 110 : team === 0 ? 450 : 1350;
    return {
      slot: entry.slot,
      userId: entry.userId,
      username: entry.username,
      avatarUrl: entry.avatarUrl || null,
      hero,
      team,
      x,
      y: GROUND,
      vx: 0,
      vy: 0,
      face: this.mode === "pvp" && team === 1 ? -1 : 1,
      hp: def.hp,
      maxHp: def.hp,
      stamina: def.st,
      maxStamina: def.st,
      flasks: def.flasks,
      state: "free",
      stateT: 0,
      hurtDur: 0.35,
      invuln: 0,
      skill1Cooldown: 0,
      skill2Cooldown: 0,
      buffT: 0,
      buffKind: "",
      reviveProgress: 0,
      act: "",
      actSeq: 0,
      combo: 0,
      dodgeDir: 1,
      lastProcessedInput: 0,
      action: null,
      lastAttackEnd: -10,
      comboIdx: -1,
      stDelay: 0,
      input: Object.fromEntries(ACTIONS.map((a) => [a, false])),
      buf: Object.fromEntries(ACTIONS.map((a) => [a, 0])),
      jumpHeld: false,
      ping: null,
      connected: true,
      forfeited: false,
      reconnectRemaining: 0,
    };
  }

  _makeBoss(count) {
    const def = D.BOSSES[this.bossId];
    const hp = Math.round(def.hp * (1 + 0.4 * Math.max(0, count - 2)));
    return {
      id: this.bossId,
      x: 1400,
      y: GROUND,
      face: -1,
      hp,
      maxHp: hp,
      state: "idle",
      stateT: 0,
      attack: "",
      atkSeq: 0,
      atkHit: 0.7,
      atkDur: 1.2,
      phase: 1,
      revived: false,
      targetSlot: 0,
      moving: false,
      cooldown: 1.5,
      atkT: 0,
      fired: false,
      dashHit: false,
    };
  }

  /* ------------------------------ public api ------------------------------ */

  player(slot) {
    return this.players.find((p) => p.slot === slot) || null;
  }

  setInput(slot, sequence, input) {
    const p = this.player(slot);
    if (!p || p.forfeited) return;
    const seq = Number(sequence);
    if (Number.isFinite(seq) && seq > p.lastProcessedInput) p.lastProcessedInput = seq;
    const src = input && typeof input === "object" ? input : {};
    for (const action of ACTIONS) {
      const down = src[action] === true;
      if (down && !p.input[action]) p.buf[action] = 0.22;
      p.input[action] = down && p.connected;
    }
  }

  setPing(slot, ms) {
    const p = this.player(slot);
    if (p && Number.isFinite(ms)) p.ping = clamp(Math.round(ms), 0, 9999);
  }

  setPresence(slot, { connected, reconnectRemaining = 0 }) {
    const p = this.player(slot);
    if (!p) return;
    p.connected = !!connected;
    p.reconnectRemaining = connected ? 0 : Math.max(0, reconnectRemaining);
    if (!connected) for (const a of ACTIONS) p.input[a] = false;
  }

  /** A player who left or never came back. */
  forfeit(slot) {
    const p = this.player(slot);
    if (!p || p.forfeited) return;
    p.forfeited = true;
    p.connected = false;
    p.reconnectRemaining = 0;
    for (const a of ACTIONS) p.input[a] = false;
    p.action = null;
    p.act = "";
    if (p.state !== "dead") {
      p.hp = 0;
      p.state = "dead";
      p.stateT = 0;
    }
  }

  /* ------------------------------ tick ------------------------------ */

  tick(dt) {
    if (this.ended) return;
    if (this.countdown > 0) {
      this.countdown = Math.max(0, this.countdown - dt);
      for (const p of this.players) this._physics(p, dt, true);
      return;
    }
    this.time += dt;
    for (const p of this.players) this._stepPlayer(p, dt);
    if (this.mode === "coop") {
      this._updateRevive(dt);
      this._stepBoss(dt);
    }
    this._stepProjectiles(dt);
    this._stepHazards(dt);
    this._checkEnd(dt);
    const cutoff = this.time - 1.5;
    while (this.events.length && this.events[0].t < cutoff) this.events.shift();
  }

  /* ------------------------------ players ------------------------------ */

  _physics(p, dt, frozen = false) {
    const grounded = p.y >= GROUND - 0.5;
    let direction = 0;
    if (!frozen && p.state !== "dead" && p.state !== "hurt") direction = (p.input.right ? 1 : 0) - (p.input.left ? 1 : 0);
    if (p.state !== "dead" || !grounded) {
      const target = direction * D.MOVE_SPEED;
      const rate = grounded ? 16 : 7;
      if (p.state === "hurt") p.vx *= Math.max(0, 1 - dt * 6);
      else if (p.state === "dead") p.vx *= Math.max(0, 1 - dt * 8);
      else p.vx += (target - p.vx) * Math.min(1, dt * rate);
    } else p.vx = 0;
    if (direction && p.state !== "dead" && p.state !== "hurt") p.face = direction;
    p.vy += D.GRAVITY * dt;
    p.x = clamp(p.x + p.vx * dt, X_MIN, X_MAX);
    p.y += p.vy * dt;
    if (p.y >= GROUND) {
      p.y = GROUND;
      p.vy = 0;
    }
  }

  _stepPlayer(p, dt) {
    p.invuln = Math.max(0, p.invuln - dt);
    p.skill1Cooldown = Math.max(0, p.skill1Cooldown - dt);
    p.skill2Cooldown = Math.max(0, p.skill2Cooldown - dt);
    if (p.buffT > 0) {
      p.buffT = Math.max(0, p.buffT - dt);
      if (p.buffT === 0) p.buffKind = "";
    }
    for (const a of ACTIONS) p.buf[a] = Math.max(0, p.buf[a] - dt);

    if (p.state === "dead") {
      p.stateT += dt;
      this._physics(p, dt);
      return;
    }

    // Jump on the rising edge, exactly like the client prediction.
    const grounded = p.y >= GROUND - 0.5;
    if (p.input.jump && !p.jumpHeld && grounded && p.state !== "hurt") p.vy = -D.JUMP_SPEED;
    p.jumpHeld = p.input.jump;

    if (p.state === "hurt") {
      p.stateT += dt;
      if (p.stateT >= p.hurtDur) {
        p.state = "free";
        p.stateT = 0;
      }
    } else {
      if (!p.action) this._startFromInput(p);
      if (p.action) this._advanceAction(p, dt);
      if (!p.action && p.state !== "hurt") this._updateBlock(p, dt);
    }

    // Stamina recovery.
    if (p.stDelay > 0) p.stDelay -= dt;
    else if (p.stamina < p.maxStamina) {
      const rate = p.state === "block" ? D.STAMINA_REGEN * 0.4 : D.STAMINA_REGEN;
      p.stamina = Math.min(p.maxStamina, p.stamina + rate * dt);
    }
    this._physics(p, dt);
  }

  _updateBlock(p, dt) {
    const want = p.input.block && p.stamina > 0;
    if (want && p.state === "free") {
      p.state = "block";
      p.stateT = 0;
    } else if (!want && p.state === "block") {
      p.state = "free";
      p.stateT = 0;
    } else if (p.state === "block" || p.state === "free") p.stateT += dt;
  }

  _startFromInput(p) {
    const b = p.buf;
    if (b.heal > 0) {
      if (this._startAction(p, "heal")) return this._consume(p, "heal");
      b.heal = 0;
    }
    if (b.skill2 > 0 && this._startAction(p, "skill2")) return this._consume(p, "skill2");
    if (b.skill1 > 0 && this._startAction(p, "skill1")) return this._consume(p, "skill1");
    if (b.parry > 0 && this._startAction(p, "parry")) return this._consume(p, "parry");
    if (b.dodge > 0 && this._startAction(p, "dodge")) return this._consume(p, "dodge");
    if (b.attack > 0 && this._startAction(p, "attack")) return this._consume(p, "attack");
    return undefined;
  }

  _consume(p, key) {
    p.buf[key] = 0;
    return true;
  }

  _actionDef(p, act) {
    const hero = D.HEROES[p.hero];
    const buffed = p.buffT > 0;
    if (act === "heal") return { dur: 0.9, fire: 0.5, stretch: 1, cost: 0, kind: "heal" };
    if (act === "attack") {
      const a = hero.attack;
      if (a.combo) {
        const idx = this._nextCombo(p, a.combo.length);
        const step = a.combo[idx];
        return {
          idx, kind: "melee", cost: step.cost,
          total: (step.w + step.a + step.r) * a.stretch, fireAt: step.w * a.stretch,
          melee: { reach: step.reach, dmg: a.dmg[idx], heavy: idx === 2 },
        };
      }
      const t = (buffed && a.buffed) || a;
      return { ...a, dur: t.dur, fire: t.fire, melee: a.melee, proj: a.proj };
    }
    if (act === "dodge") {
      const d = hero.dodge;
      const t = (buffed && d.buffed) || d;
      return { dur: t.dur, fire: t.fire, stretch: 1, cost: d.cost == null ? D.DODGE_COST : d.cost, kind: "dodge" };
    }
    if (act === "parry") {
      const a = hero.parry;
      return { ...a, stretch: 1 };
    }
    const s = hero[act];
    return { ...s, stretch: 1 };
  }

  _nextCombo(p, length) {
    if (this.time - p.lastAttackEnd < D.COMBO_WINDOW && p.comboIdx >= 0 && p.comboIdx < length - 1) return p.comboIdx + 1;
    return 0;
  }

  _startAction(p, act) {
    if (p.state === "hurt" || p.state === "dead" || p.action) return false;
    const def = this._actionDef(p, act);
    const cost = def.cost || 0;
    if (act === "heal" && (p.flasks <= 0 || p.hp >= p.maxHp)) return false;
    if (act === "skill1" && p.skill1Cooldown > 0) return false;
    if (act === "skill2" && p.skill2Cooldown > 0) return false;
    if (cost > 0 && p.stamina < Math.min(cost, 10)) return false;

    const total = def.total != null ? def.total : def.dur * (def.stretch || 1);
    const fireAt = def.fireAt != null ? def.fireAt : (def.fire || 0) * (def.stretch || 1);
    p.action = { act, def, t: 0, total, fireAt, fired: false };
    p.act = act;
    p.actSeq += 1;
    if (act === "attack") {
      p.combo = def.idx != null ? def.idx : 0;
      p.comboIdx = def.idx != null ? def.idx : -1;
    }
    if (cost > 0) {
      p.stamina = Math.max(0, p.stamina - cost);
      p.stDelay = p.stamina <= 0 ? 1.15 : D.STAMINA_DELAY + 0.1;
    }
    if (act === "skill1") p.skill1Cooldown = def.cd;
    if (act === "skill2") p.skill2Cooldown = def.cd;
    if (act === "heal") p.flasks -= 1;
    if (p.state === "block") {
      p.state = "free";
      p.stateT = 0;
    }
    if (act === "dodge") {
      const dir = (p.input.right ? 1 : 0) - (p.input.left ? 1 : 0) || p.face || 1;
      p.dodgeDir = dir;
      p.face = dir;
      p.vx = dir * D.DODGE_SPEED;
      p.invuln = Math.max(p.invuln, D.DODGE_INVULN);
    } else p.dodgeDir = p.face || 1;
    if (def.kind === "guard") p.invuln = Math.max(p.invuln, total);
    if (def.invulnerable) p.invuln = Math.max(p.invuln, total);
    return true;
  }

  _advanceAction(p, dt) {
    const a = p.action;
    a.t += dt;
    if (!a.fired && a.t >= a.fireAt) {
      a.fired = true;
      this._fireAction(p, a);
    }
    if (a.t >= a.total) {
      if (a.act === "attack") p.lastAttackEnd = this.time;
      p.action = null;
    }
  }

  _buffDamageMult(p) {
    if (p.buffKind === "wraith") return 1.4;
    if (p.buffKind === "killnux") return 1.5;
    return 1;
  }

  _fireAction(p, a) {
    const def = a.def;
    const kind = a.act === "heal" ? "heal" : a.act === "dodge" ? "dodge" : def.kind;
    switch (kind) {
      case "heal":
        p.hp = Math.min(p.maxHp, p.hp + p.maxHp * D.HEAL_FRACTION);
        break;
      case "melee": {
        const m = def.melee || {};
        this._meleeHit(p, m.reach, m.dmg, m.heavy);
        break;
      }
      case "proj":
        this._spawnProjectiles(p, def.proj);
        break;
      case "burst":
        this._burst(p, def.burst);
        break;
      case "beam":
        this._beam(p, def.beam);
        break;
      case "dash": {
        const dir = p.face || 1;
        const dist = (def.dash && def.dash.dist) || 0;
        p.x = clamp(p.x + dir * dist, X_MIN, X_MAX);
        if (def.dash && def.dash.dmg) this._meleeHit(p, def.dash.reach || 140, def.dash.dmg, false);
        else p.invuln = Math.max(p.invuln, 0.2);
        break;
      }
      case "buff":
        p.buffT = def.buff.time;
        p.buffKind = def.buff.kind;
        break;
      default:
        break;
    }
  }

  /* ------------------------------ hit resolution ------------------------------ */

  _enemies(p) {
    return this.players.filter((o) => o.team !== p.team && o.state !== "dead" && !o.forfeited);
  }

  _bossHittable() {
    const b = this.boss;
    return !!b && b.state !== "dead" && b.state !== "revive";
  }

  _damageBoss(p, dmg, heavy) {
    const b = this.boss;
    if (!this._bossHittable()) return;
    const total = Math.max(1, Math.round(dmg * this._buffDamageMult(p)));
    b.hp = Math.max(0, b.hp - total);
    this._event({ k: "boss", slot: p.slot, x: b.x, y: GROUND - 20, dmg: total, heavy: !!heavy });
    if (b.phase === 1 && b.hp <= b.maxHp * 0.5 && b.hp > 0) b.phase = 2;
    if (b.hp <= 0) {
      const def = D.BOSSES[this.bossId];
      if (def.revives && !b.revived) {
        b.state = "revive";
        b.stateT = 0;
        b.attack = "";
        b.hp = 0;
      } else {
        b.state = "dead";
        b.stateT = 0;
        b.attack = "";
      }
      this.hazards = this.hazards.filter((h) => h.vx || h.vy);
    }
  }

  _damagePlayerFromPlayer(attacker, target, dmg, heavy) {
    const total = Math.max(1, Math.round(dmg * this._buffDamageMult(attacker) * D.PVP_DAMAGE_SCALE));
    return this.hurtPlayer(target, total, attacker.x, { heavy });
  }

  _meleeHit(p, reach, dmg, heavy) {
    const f = p.face || 1;
    const a = p.x - f * 28;
    const bx = p.x + f * (reach + 28);
    const lo = Math.min(a, bx);
    const hi = Math.max(a, bx);
    if (this.mode === "coop") {
      const b = this.boss;
      if (this._bossHittable() && b.x + 90 >= lo && b.x - 90 <= hi && Math.abs(b.y - p.y) < 260) this._damageBoss(p, dmg, heavy);
    } else {
      for (const e of this._enemies(p)) {
        if (e.x + 40 >= lo && e.x - 40 <= hi && Math.abs(e.y - p.y) < 120) this._damagePlayerFromPlayer(p, e, dmg, heavy);
      }
    }
  }

  _burst(p, burst) {
    const cx = p.x + (p.face || 1) * (burst.ahead || 0);
    if (this.mode === "coop") {
      const b = this.boss;
      if (this._bossHittable() && Math.abs(b.x - cx) <= burst.radius + 90) this._damageBoss(p, burst.dmg, burst.heavy);
    } else {
      for (const e of this._enemies(p)) {
        if (Math.abs(e.x - cx) <= burst.radius + 40 && e.y >= GROUND - 150) this._damagePlayerFromPlayer(p, e, burst.dmg, burst.heavy);
      }
    }
  }

  _beam(p, beam) {
    const f = p.face || 1;
    const x2 = p.x + f * beam.reach;
    const lo = Math.min(p.x, x2);
    const hi = Math.max(p.x, x2);
    if (this.mode === "coop") {
      const b = this.boss;
      if (this._bossHittable() && b.x + 90 >= lo && b.x - 90 <= hi) this._damageBoss(p, beam.dmg, true);
    } else {
      for (const e of this._enemies(p)) {
        if (e.x + 40 >= lo && e.x - 40 <= hi && Math.abs(e.y - p.y) < beam.height) this._damagePlayerFromPlayer(p, e, beam.dmg, true);
      }
    }
  }

  _spawnProjectiles(p, spec) {
    const count = spec.count || 1;
    const f = p.face || 1;
    for (let i = 0; i < count; i++) {
      const offset = count > 1 ? (i - (count - 1) / 2) * (spec.spread || 0.1) : 0;
      this.projectiles.push({
        id: this.nextId++,
        owner: p.slot,
        team: p.team,
        type: spec.type,
        x: p.x + f * 34,
        y: p.y - 78,
        vx: f * spec.speed * Math.cos(offset),
        vy: spec.speed * Math.sin(offset),
        radius: spec.radius,
        life: spec.life,
        dmg: spec.dmg,
        pierce: !!spec.pierce,
        hit: new Set(),
        mult: this._buffDamageMult(p),
      });
    }
  }

  _stepProjectiles(dt) {
    const keep = [];
    for (const pr of this.projectiles) {
      pr.x += pr.vx * dt;
      pr.y += pr.vy * dt;
      pr.life -= dt;
      let alive = pr.life > 0 && pr.x > -50 && pr.x < D.WORLD + 50 && pr.y < GROUND + 30;
      const owner = this.player(pr.owner);
      if (alive && owner) {
        if (this.mode === "coop") {
          const b = this.boss;
          if (this._bossHittable() && !pr.hit.has("boss") && Math.abs(pr.x - b.x) < 90 + pr.radius && pr.y > GROUND - 300 && pr.y < GROUND + 20) {
            pr.hit.add("boss");
            this._damageBoss(owner, pr.dmg, false);
            if (!pr.pierce) alive = false;
          }
        } else {
          for (const e of this._enemies(owner)) {
            if (pr.hit.has(e.slot)) continue;
            if (Math.abs(pr.x - e.x) < 40 + pr.radius && Math.abs(pr.y - (e.y - 70)) < 90) {
              pr.hit.add(e.slot);
              this._damagePlayerFromPlayer(owner, e, pr.dmg, false);
              if (!pr.pierce) {
                alive = false;
                break;
              }
            }
          }
        }
      }
      if (alive) keep.push(pr);
    }
    this.projectiles = keep;
  }

  /** Applies damage to a player. Returns "parried" | "blocked" | "hit" | "ignored". */
  hurtPlayer(t, dmg, srcX, { heavy = false } = {}) {
    if (t.state === "dead" || t.invuln > 0 || this.ended) return "ignored";
    const hero = D.HEROES[t.hero];
    const act = t.action;
    if (act && act.def.kind === "parry" && hero.parryType === "parry") {
      const window = act.def.window || D.PARRY_WINDOW;
      if (act.t < window) {
        t.invuln = Math.max(t.invuln, 0.35);
        t.stamina = Math.min(t.maxStamina, t.stamina + 20);
        this._event({ k: "parry", slot: t.slot, x: t.x + (t.face || 1) * 40, y: t.y });
        return "parried";
      }
    }
    let amount = dmg;
    if (t.buffKind === "wraith") amount *= 0.8;
    if (t.buffKind === "killnux") amount *= 0.8;
    amount = Math.max(0, Math.round(amount));
    const away = t.x < srcX ? -1 : 1;

    if (t.state === "block" && !t.action && t.stamina > 0) {
      amount = Math.round(amount * D.BLOCK_DAMAGE);
      t.hp = Math.max(0, t.hp - amount);
      t.stamina = Math.max(0, t.stamina - D.BLOCK_STAMINA_DRAIN);
      t.stDelay = Math.max(t.stDelay, 0.9);
      t.invuln = heavy ? 0.6 : 0.35;
      t.vx = away * (heavy ? 420 : 200);
      this._event({ k: "block", slot: t.slot, x: t.x + (t.face || 1) * 40, y: t.y, dmg: amount });
      if (t.hp <= 0) this._kill(t);
      return "blocked";
    }
    t.hp = Math.max(0, t.hp - amount);
    t.action = null;
    t.act = "";
    t.invuln = heavy ? 0.8 : 0.5;
    this._event({ k: "hit", slot: t.slot, x: t.x, y: t.y, dmg: amount });
    if (t.hp <= 0) {
      this._kill(t);
      return "hit";
    }
    t.state = "hurt";
    t.stateT = 0;
    t.hurtDur = heavy ? 0.6 : 0.35;
    t.vx = away * (heavy ? 520 : 280);
    if (heavy) t.vy = -330;
    return "hit";
  }

  _kill(t) {
    t.hp = 0;
    t.state = "dead";
    t.stateT = 0;
    t.action = null;
    t.act = "";
    t.reviveProgress = 0;
    for (const a of ACTIONS) t.input[a] = false;
  }

  _event(ev) {
    this.events.push({ id: this.nextEventId++, t: this.time, ...ev });
  }

  /* ------------------------------ co-op revive ------------------------------ */

  _updateRevive(dt) {
    for (const down of this.players) {
      if (down.state !== "dead" || down.forfeited) continue;
      let rescuer = null;
      let best = Infinity;
      for (const c of this.players) {
        if (c === down || c.state === "dead" || c.forfeited || !c.input.block) continue;
        const d = Math.abs(c.x - down.x);
        if (d <= D.REVIVE_RANGE && Math.abs(c.y - down.y) < 80 && d < best) {
          best = d;
          rescuer = c;
        }
      }
      if (rescuer) {
        down.reviveProgress = Math.min(D.REVIVE_TIME, down.reviveProgress + dt);
        rescuer.vx *= 0.72;
        if (down.reviveProgress >= D.REVIVE_TIME) {
          down.hp = Math.max(1, Math.round(down.maxHp * D.REVIVE_HP));
          down.state = "free";
          down.stateT = 0;
          down.reviveProgress = 0;
          down.invuln = 2;
          down.vx = (down.x < rescuer.x ? -1 : 1) * 120;
          down.vy = -170;
        }
      } else down.reviveProgress = Math.max(0, down.reviveProgress - dt * 0.35);
    }
  }

  /* ------------------------------ boss ------------------------------ */

  _livingPlayers() {
    return this.players.filter((p) => p.state !== "dead" && !p.forfeited);
  }

  _stepBoss(dt) {
    const b = this.boss;
    const def = D.BOSSES[this.bossId];
    b.stateT += dt;
    b.moving = false;
    if (b.state === "dead") return;
    if (b.state === "revive") {
      if (b.stateT >= 4) {
        b.hp = Math.round(b.maxHp * 0.5);
        b.state = "idle";
        b.stateT = 0;
        b.phase = 2;
        b.revived = true;
        b.cooldown = 1;
      }
      return;
    }
    const alive = this._livingPlayers();
    if (!alive.length) return;
    let target = alive[0];
    for (const p of alive) if (Math.abs(p.x - b.x) < Math.abs(target.x - b.x)) target = p;
    b.targetSlot = target.slot;
    const rage = b.phase > 1;
    const speedMult = rage ? 1.25 : 1;

    if (b.state === "attack") {
      b.atkT += dt;
      b.stateT = b.atkT;
      const spec = D.BOSS_ATTACKS[b.attack];
      if (!b.fired && b.atkT >= b.atkHit) {
        b.fired = true;
        this._fireBossAttack(b, spec, target, def);
      }
      if (b.attack === "dash" && b.atkT >= b.atkHit && b.atkT < b.atkHit + spec.time) {
        b.x = clamp(b.x + b.face * spec.speed * dt, X_MIN + 40, X_MAX - 40);
        if (!b.dashHit) {
          for (const p of this._livingPlayers()) {
            if (Math.abs(p.x - b.x) < 95 && p.y > GROUND - 120) {
              b.dashHit = true;
              this.hurtPlayer(p, spec.dmg * def.dmg * (rage ? 1.2 : 1), b.x, { heavy: true });
              break;
            }
          }
        }
      }
      if (b.atkT >= b.atkDur) {
        b.state = "idle";
        b.stateT = 0;
        b.attack = "";
        b.cooldown = (0.5 + this.rng() * 0.7) * (rage ? 0.7 : 1);
      }
      return;
    }

    // idle: face and chase the nearest knight
    b.face = target.x < b.x ? -1 : 1;
    const dist = Math.abs(target.x - b.x);
    b.cooldown -= dt;
    if (dist > 170) {
      b.x = clamp(b.x + b.face * def.speed * speedMult * dt, X_MIN + 40, X_MAX - 40);
      b.moving = true;
    }
    if (b.cooldown <= 0) this._startBossAttack(b, this._pickBossAttack(dist, rage));
  }

  _pickBossAttack(dist, rage) {
    const r = this.rng();
    if (dist < 260) {
      if (r < 0.45) return "swing";
      if (r < 0.75) return "slam";
      if (r < 0.9) return "bolt";
      return "dash";
    }
    if (r < 0.4) return "bolt";
    if (r < 0.8 || !rage) return "dash";
    return "slam";
  }

  _startBossAttack(b, name) {
    const spec = D.BOSS_ATTACKS[name];
    b.state = "attack";
    b.attack = name;
    b.atkSeq += 1;
    b.atkHit = spec.hit;
    b.atkDur = spec.dur;
    b.atkT = 0;
    b.stateT = 0;
    b.fired = false;
    b.dashHit = false;
    if (name === "slam") {
      const def = D.BOSSES[this.bossId];
      this.hazards.push({
        id: this.nextId++, type: "slam", x: b.x, y: GROUND, vx: 0, vy: 0,
        radius: spec.radius, delay: spec.hit, age: 0, life: spec.hit + 0.7,
        dmg: spec.dmg * def.dmg * (b.phase > 1 ? 1.25 : 1), resolved: false,
      });
    }
  }

  _fireBossAttack(b, spec, target, def) {
    const rage = b.phase > 1;
    const mult = def.dmg * (rage ? 1.25 : 1);
    if (b.attack === "swing") {
      for (const p of this._livingPlayers()) {
        const ahead = (p.x - b.x) * b.face;
        if (ahead > -50 && ahead < 270 && p.y > GROUND - 110) this.hurtPlayer(p, spec.dmg * mult, b.x, { heavy: false });
      }
    } else if (b.attack === "bolt") {
      const count = rage ? 3 : 1;
      const sx = b.x + b.face * 64;
      const sy = GROUND - 120;
      const baseAngle = Math.atan2(target.y - 70 - sy, target.x - sx);
      for (let i = 0; i < count; i++) {
        const angle = baseAngle + (i - (count - 1) / 2) * 0.22;
        this.hazards.push({
          id: this.nextId++, type: "bolt", x: sx, y: sy,
          vx: Math.cos(angle) * spec.speed, vy: Math.sin(angle) * spec.speed,
          radius: spec.radius, delay: 0, age: 0, life: 2.2, dmg: spec.dmg * mult, resolved: false,
        });
      }
    }
  }

  _stepHazards(dt) {
    const keep = [];
    for (const h of this.hazards) {
      h.age += dt;
      let alive = h.age < h.life;
      if (h.type === "slam") {
        if (!h.resolved && h.age >= h.delay) {
          h.resolved = true;
          for (const p of this._livingPlayers()) {
            if (Math.abs(p.x - h.x) <= h.radius + 30 && p.y >= GROUND - 70) this.hurtPlayer(p, h.dmg, h.x, { heavy: true });
          }
        }
      } else {
        h.x += h.vx * dt;
        h.y += h.vy * dt;
        if (h.x < -80 || h.x > D.WORLD + 80 || h.y > GROUND + 40 || h.y < -200) alive = false;
        if (alive) {
          for (const p of this._livingPlayers()) {
            if (Math.abs(p.x - h.x) < 35 + h.radius && Math.abs(p.y - 70 - h.y) < 70 + h.radius) {
              this.hurtPlayer(p, h.dmg, h.x - Math.sign(h.vx || 1) * 30, { heavy: false });
              alive = false;
              break;
            }
          }
        }
      }
      if (alive) keep.push(h);
    }
    this.hazards = keep;
  }

  /* ------------------------------ end of match ------------------------------ */

  _checkEnd(dt) {
    if (this.ended) return;
    if (this.endTimer) {
      this.endTimer.left -= dt;
      if (this.endTimer.left <= 0) this._finish(this.endTimer.result);
      return;
    }
    if (this.mode === "coop") {
      if (this.boss.state === "dead") this.endTimer = { left: 2.5, result: { outcome: "players", winnerTeam: 0 } };
      else if (!this._livingPlayers().length) this.endTimer = { left: 1.5, result: { outcome: "boss", winnerTeam: null } };
    } else {
      const alive = [0, 1].map((team) => this.players.some((p) => p.team === team && p.state !== "dead" && !p.forfeited));
      if (!alive[0] || !alive[1]) {
        const winnerTeam = alive[0] ? 0 : alive[1] ? 1 : null;
        this.endTimer = { left: 1.5, result: { outcome: "elimination", winnerTeam } };
      }
    }
  }

  _finish(result) {
    this.ended = true;
    this.result = result;
  }

  /** Used when a disconnected player's reconnect window ran out. */
  forceEnd(result) {
    if (!this.ended) this._finish(result);
  }

  /* ------------------------------ snapshot ------------------------------ */

  snapshot() {
    return {
      t: round(this.time, 3),
      countdown: round(this.countdown, 2),
      players: this.players.map((p) => ({
        slot: p.slot,
        username: p.username,
        team: p.team,
        hero: p.hero,
        x: round(p.x),
        y: round(p.y),
        vx: round(p.vx),
        vy: round(p.vy),
        face: p.face < 0 ? -1 : 1,
        hp: round(p.hp),
        maxHp: p.maxHp,
        stamina: round(p.stamina),
        maxStamina: p.maxStamina,
        flasks: p.flasks,
        state: p.state,
        stateT: round(p.stateT, 2),
        invuln: round(p.invuln, 2),
        skill1Cooldown: round(p.skill1Cooldown),
        skill2Cooldown: round(p.skill2Cooldown),
        buffT: round(p.buffT),
        reviveProgress: round(p.reviveProgress, 2),
        act: p.act,
        actSeq: p.actSeq,
        combo: p.combo,
        dodgeDir: p.dodgeDir,
        lastProcessedInput: p.lastProcessedInput,
        ping: p.ping,
        connected: p.connected,
        forfeited: p.forfeited,
        reconnectRemaining: Math.round(p.reconnectRemaining),
      })),
      boss: this.boss
        ? {
            x: round(this.boss.x),
            y: this.boss.y,
            face: this.boss.face,
            hp: Math.round(this.boss.hp),
            maxHp: this.boss.maxHp,
            state: this.boss.state,
            stateT: round(this.boss.stateT, 2),
            attack: this.boss.attack,
            atkSeq: this.boss.atkSeq,
            atkHit: this.boss.atkHit,
            atkDur: this.boss.atkDur,
            phase: this.boss.phase,
            revived: this.boss.revived,
            targetSlot: this.boss.targetSlot,
            moving: this.boss.moving,
          }
        : null,
      projectiles: this.projectiles.map((p) => ({
        id: p.id, type: p.type, team: p.team, x: round(p.x), y: round(p.y), vx: round(p.vx), vy: round(p.vy), radius: p.radius,
      })),
      hazards: this.hazards.map((h) => ({
        id: h.id, type: h.type, x: round(h.x), y: round(h.y), vx: round(h.vx), vy: round(h.vy),
        radius: h.radius, delay: h.delay, age: round(h.age, 2), life: h.life,
      })),
      events: this.events.filter((e) => this.time - e.t < 1).map(({ id, k, slot, x, y, dmg }) => ({ id, k, slot, x: round(x), y: round(y), dmg })),
    };
  }
}

module.exports = { Match, ACTIONS };
