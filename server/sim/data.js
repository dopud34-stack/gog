"use strict";

/* All balance numbers live in this one file.
   Timings (dur / fire / stretch) mirror the ONL_ACTIONS table in public/game.js so the
   animation the client plays lines up with the moment the server applies damage. */

const WORLD = 1800;
const GROUND = 470;
const MOVE_SPEED = 250;
const JUMP_SPEED = 900;
const GRAVITY = 2300;
const DODGE_SPEED = 720;
const X_MIN = 35;
const X_MAX = WORLD - 35;

const PARRY_WINDOW = 0.28;
const RONIN_PARRY_WINDOW = 0.58;
const REVIVE_TIME = 2.4;
const REVIVE_RANGE = 118;
const REVIVE_HP = 0.45;
const COMBO_WINDOW = 0.55;
const HEAL_FRACTION = 0.4;
const PVP_DAMAGE_SCALE = 0.35;
const STAMINA_REGEN = 45;
const STAMINA_DELAY = 0.7;
const DODGE_COST = 25;
const DODGE_INVULN = 0.26;
const BLOCK_DAMAGE = 0.75;
const BLOCK_STAMINA_DRAIN = 22;

const ATK = [
  { w: 0.02, a: 0.08, r: 0.09, cost: 20, reach: 122, lunge: 40 },
  { w: 0.02, a: 0.08, r: 0.09, cost: 20, reach: 128, lunge: 40 },
  { w: 0.03, a: 0.09, r: 0.17, cost: 20, reach: 160, lunge: 80 },
];
const WRAITH_ATK = [
  { w: 0.114, a: 0.106, r: 0.16, cost: 20, reach: 132, lunge: 49 },
  { w: 0.101, a: 0.108, r: 0.151, cost: 20, reach: 136, lunge: 40 },
  { w: 0.346, a: 0.144, r: 0.23, cost: 20, reach: 172, lunge: 83 },
];
const KILL_ATK = [
  { w: 0.3, a: 0.17, r: 0.34, cost: 30, reach: 168, lunge: 58 },
  { w: 0.25, a: 0.17, r: 0.36, cost: 30, reach: 172, lunge: 62 },
  { w: 0.38, a: 0.19, r: 0.52, cost: 30, reach: 184, lunge: 74 },
];

/* Action shapes:
   melee  { reach, dmg, heavy }          hit box in front of the player
   proj   { type, speed, dmg, radius, life, count, spread, pierce }
   burst  { dmg, radius, ahead, heavy }  area hit centred ahead of the player
   beam   { reach, dmg, height }         long instant line
   dash   { dist, dmg, reach }           fast move forward, optional hit
   buff   { time, kind }                 transformation / stance
   guard  { }                            short invulnerable stance                 */
const HEROES = {
  knight: {
    hp: 500, st: 140, flasks: 7, parryType: "parry",
    attack: { combo: ATK, stretch: 1.6, dmg: [90, 90, 150], kind: "melee" },
    dodge: { dur: 0.34, fire: 0 },
    parry: { dur: 0.62, fire: 0, kind: "parry", cost: 20 },
    skill1: { dur: 0.3, fire: 0.1, cd: 30, cost: 30, kind: "proj", proj: { type: "slash", speed: 900, dmg: 300, radius: 28, life: 1.1 } },
    skill2: { dur: 0.82, fire: 0.55, cd: 80, cost: 50, kind: "burst", burst: { dmg: 800, radius: 230, ahead: 200, heavy: true } },
  },
  shadow: {
    hp: 400, st: 200, flasks: 6,
    attack: { dur: 0.16, fire: 0.06, stretch: 1.7, cost: 20, kind: "proj", proj: { type: "arrow", speed: 1500, dmg: 60, radius: 10, life: 1.1 } },
    dodge: { dur: 0.34, fire: 0 },
    parry: { dur: 0.23, fire: 0.07, kind: "dash", cost: 20, dash: { dist: 280 } },
    skill1: { dur: 0.8, fire: 0.22, cd: 30, cost: 40, kind: "proj", proj: { type: "piercing-arrow", speed: 1400, dmg: 110, radius: 12, life: 1.2, count: 5, spread: 0.07, pierce: true } },
    skill2: { dur: 0.42, fire: 0.3, cd: 45, cost: 45, kind: "burst", burst: { dmg: 1000, radius: 300, ahead: 300 } },
  },
  ronin: {
    hp: 500, st: 300, flasks: 6, parryType: "parry",
    attack: { combo: ATK, stretch: 1.6, dmg: [100, 100, 170], kind: "melee" },
    dodge: { dur: 0.23, fire: 0.07 },
    parry: { dur: 0.72, fire: 0, kind: "parry", cost: 20, window: 0.58 },
    skill1: { dur: 0.34, fire: 0.16, cd: 30, cost: 35, kind: "dash", dash: { dist: 240, dmg: 500, reach: 150 } },
    skill2: { dur: 0.72, fire: 0.48, cd: 60, cost: 50, kind: "proj", proj: { type: "bloodflame", speed: 800, dmg: 900, radius: 34, life: 1.2, pierce: true } },
  },
  regal: {
    hp: 450, st: 250, flasks: 6,
    attack: { dur: 0.38, fire: 0.1, stretch: 1, cost: 20, kind: "melee", melee: { reach: 150, dmg: 110 } },
    dodge: { dur: 0.34, fire: 0 },
    parry: { dur: 0.28, fire: 0.09, kind: "proj", cost: 20, proj: { type: "arrow", speed: 1500, dmg: 90, radius: 10, life: 1.0 } },
    skill1: { dur: 0.6, fire: 0.28, cd: 30, cost: 35, kind: "proj", proj: { type: "arcane", speed: 480, dmg: 500, radius: 30, life: 2.2 } },
    skill2: { dur: 0.55, fire: 0.18, cd: 80, cost: 55, kind: "beam", beam: { reach: 720, dmg: 1000, height: 140 } },
  },
  wizard: {
    hp: 300, st: 200, flasks: 6,
    attack: { dur: 0.3, fire: 0.11, stretch: 1.2, cost: 18, kind: "proj", proj: { type: "arcane", speed: 900, dmg: 70, radius: 12, life: 1.3 } },
    dodge: { dur: 0.23, fire: 0.07 },
    parry: { dur: 0.36, fire: 0.07, kind: "melee", cost: 20, melee: { reach: 140, dmg: 120 } },
    skill1: { dur: 0.82, fire: 0.4, cd: 40, cost: 40, kind: "proj", proj: { type: "summon", speed: 600, dmg: 300, radius: 20, life: 1.6, count: 3, spread: 0.12 } },
    skill2: { dur: 1.65, fire: 1.05, cd: 99, cost: 60, kind: "burst", burst: { dmg: 1000, radius: 320, ahead: 320, heavy: true } },
  },
  killnux: {
    hp: 600, st: 300, flasks: 6,
    attack: { combo: KILL_ATK, stretch: 1.6, dmg: [120, 120, 200], kind: "melee", killStyle: true },
    dodge: { dur: 0.4, fire: 0 },
    parry: { dur: 0.4, fire: 0, kind: "guard", cost: 15 },
    skill1: { dur: 1.16, fire: 0.52, cd: 30, cost: 40, kind: "proj", proj: { type: "slash", speed: 760, dmg: 400, radius: 34, life: 1.2, pierce: true } },
    skill2: { dur: 1.35, fire: 0.65, cd: 60, cost: 50, kind: "buff", buff: { time: 20, kind: "killnux" } },
  },
  wraithknight: {
    hp: 500, st: 300, flasks: 6, parryType: "parry",
    attack: { combo: WRAITH_ATK, stretch: 1.6, dmg: [150, 150, 150], kind: "melee" },
    dodge: { dur: 0.42, fire: 0, buffed: { dur: 0.3, fire: 0.1 } },
    parry: { dur: 0.62, fire: 0, kind: "parry", cost: 20 },
    skill1: { dur: 1.35, fire: 0.48, cd: 40, cost: 40, kind: "proj", proj: { type: "arcane", speed: 700, dmg: 200, radius: 26, life: 1.4, count: 3, spread: 0.1 } },
    skill2: { dur: 2.35, fire: 1.18, cd: 90, cost: 50, kind: "buff", buff: { time: 40, kind: "wraith" } },
  },
  stormbound: {
    hp: 500, st: 400, flasks: 6,
    attack: { dur: 0.5, fire: 0.16, stretch: 1, cost: 40, kind: "proj", proj: { type: "lightning", speed: 1100, dmg: 190, radius: 18, life: 1.2 }, buffed: { dur: 0.5, fire: 0.14 } },
    dodge: { dur: 0.3, fire: 0, cost: 20, buffed: { dur: 0.3, fire: 0.08 } },
    parry: { dur: 0.5, fire: 0.16, kind: "proj", cost: 40, proj: { type: "lightning", speed: 1100, dmg: 190, radius: 18, life: 1.2 } },
    skill1: { dur: 1.35, fire: 0.45, cd: 80, cost: 40, kind: "buff", buff: { time: 40, kind: "storm" } },
    skill2: { dur: 1.48, fire: 1.24, cd: 45, cost: 60, kind: "burst", burst: { dmg: 600, radius: 260, ahead: 0, heavy: true }, invulnerable: true },
  },
};

const HERO_IDS = Object.keys(HEROES);

/* Server boss: four generic attacks, tuned per boss. hp values match the single-player game. */
const BOSSES = {
  sentinel: { hp: 4000, dmg: 1.0, speed: 150 },
  art: { hp: 12000, dmg: 1.2, speed: 165 },
  demon: { hp: 16000, dmg: 1.3, speed: 150 },
  shogun: { hp: 15000, dmg: 1.35, speed: 170 },
  volturus: { hp: 15000, dmg: 1.4, speed: 160, revives: true },
  wraith: { hp: 15000, dmg: 1.4, speed: 160 },
  warden: { hp: 25000, dmg: 1.6, speed: 150 },
  spire: { hp: 30000, dmg: 1.8, speed: 160 },
};
const BOSS_IDS = Object.keys(BOSSES);

const BOSS_ATTACKS = {
  swing: { hit: 0.7, dur: 1.2, dmg: 90 },
  slam: { hit: 0.9, dur: 1.5, dmg: 130, radius: 240 },
  bolt: { hit: 0.8, dur: 1.3, dmg: 80, speed: 650, radius: 26 },
  dash: { hit: 0.6, dur: 1.6, dmg: 110, speed: 900, time: 0.5 },
};

module.exports = {
  WORLD, GROUND, MOVE_SPEED, JUMP_SPEED, GRAVITY, DODGE_SPEED, X_MIN, X_MAX,
  PARRY_WINDOW, RONIN_PARRY_WINDOW, REVIVE_TIME, REVIVE_RANGE, REVIVE_HP, COMBO_WINDOW,
  HEAL_FRACTION, PVP_DAMAGE_SCALE, STAMINA_REGEN, STAMINA_DELAY, DODGE_COST, DODGE_INVULN,
  BLOCK_DAMAGE, BLOCK_STAMINA_DRAIN, HEROES, HERO_IDS, BOSSES, BOSS_IDS, BOSS_ATTACKS,
};
