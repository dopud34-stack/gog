"use strict";

(() => {
  const ACTIONS = ["left", "right", "down", "block", "jump", "attack", "parry", "dodge", "heal", "skill1", "skill2"];
  const input = Object.fromEntries(ACTIONS.map((action) => [action, false]));
  const snapshots = [];
  const pending = [];
  const GROUND = 470;
  const WORLD = 1800;
  const MOVE_SPEED = 250;
  const JUMP_SPEED = 900;
  const GRAVITY = 2300;
  const INTERPOLATION_MS = 100;
  let socket = null;
  let active = false;
  let sequence = 0;
  let localSlot = 0;
  let localTeam = 0;
  let matchMode = "pvp";
  let predicted = null;
  let lastFrame = 0;
  let sendTimer = null;
  let frameHandle = 0;
  let previousPad = {};
  let connectionAlive = true;

  const resultScreen = document.getElementById("onlineMatchResult");
  const resultTitle = document.getElementById("onlineResultTitle");
  const resultCopy = document.getElementById("onlineResultCopy");
  const lobbyScreen = document.getElementById("onlineLobby");
  const notice = document.getElementById("onlineMatchNotice");
  const noticeTitle = document.getElementById("onlineMatchNoticeTitle");
  const noticeText = document.getElementById("onlineMatchNoticeText");
  let noticeTimer = null;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function sendInput() {
    if (!active || !socket || !socket.connected) return;
    const packet = { sequence: ++sequence, input: { ...input } };
    pending.push({ ...packet, sentAt: performance.now() });
    if (pending.length > 120) pending.splice(0, pending.length - 120);
    socket.emit("match:input", packet);
  }

  function setInput(action, down) {
    if (!active || !ACTIONS.includes(action) || input[action] === !!down) return;
    input[action] = !!down;
    sendInput();
  }

  function predict(dt) {
    if (!predicted || predicted.state === "dead" || !connectionAlive) return;
    const direction = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const grounded = predicted.y >= GROUND - 0.5;
    const target = direction * MOVE_SPEED;
    predicted.vx += (target - predicted.vx) * Math.min(1, dt * (grounded ? 16 : 7));
    if (direction) predicted.face = direction;
    if (input.jump && !predicted.jumpHeld && grounded) predicted.vy = -JUMP_SPEED;
    if (input.dodge && !predicted.dodgeHeld) predicted.vx = (direction || predicted.face || 1) * 720;
    predicted.jumpHeld = input.jump;
    predicted.dodgeHeld = input.dodge;
    predicted.vy += GRAVITY * dt;
    predicted.x = clamp(predicted.x + predicted.vx * dt, 35, WORLD - 35);
    predicted.y += predicted.vy * dt;
    if (predicted.y >= GROUND) {
      predicted.y = GROUND;
      predicted.vy = 0;
    }
  }

  function interpolate(a, b, amount) {
    const output = { ...b };
    for (const key of ["x", "y", "vx", "vy", "hp", "stamina", "stateT", "invuln", "skill1Cooldown", "skill2Cooldown", "buffT"])
      if (Number.isFinite(a[key]) && Number.isFinite(b[key])) output[key] = a[key] + (b[key] - a[key]) * amount;
    return output;
  }

  function renderedSnapshot(now) {
    if (!snapshots.length) return null;
    const target = now - INTERPOLATION_MS;
    let older = snapshots[0];
    let newer = snapshots[snapshots.length - 1];
    for (let index = 1; index < snapshots.length; index++) {
      if (snapshots[index].receivedAt >= target) {
        older = snapshots[index - 1];
        newer = snapshots[index];
        break;
      }
      older = snapshots[index];
    }
    const span = Math.max(1, newer.receivedAt - older.receivedAt);
    const amount = clamp((target - older.receivedAt) / span, 0, 1);
    const olderBySlot = new Map(older.players.map((player) => [player.slot, player]));
    const players = newer.players.map((player) => {
      const old = olderBySlot.get(player.slot) || player;
      if (player.slot === localSlot && predicted) return { ...player, x: predicted.x, y: predicted.y, vx: predicted.vx, vy: predicted.vy, face: predicted.face };
      return interpolate(old, player, amount);
    });
    const oldProjectiles = new Map((older.projectiles || []).map((item) => [item.id, item]));
    const projectiles = (newer.projectiles || []).map((item) => interpolate(oldProjectiles.get(item.id) || item, item, amount));
    const oldHazards = new Map((older.hazards || []).map((item) => [item.id, item]));
    const hazards = (newer.hazards || []).map((item) => interpolate(oldHazards.get(item.id) || item, item, amount));
    const boss = newer.boss
      ? interpolate(older.boss || newer.boss, newer.boss, amount)
      : null;
    return { ...newer, players, projectiles, hazards, boss };
  }

  function pollGamepad() {
    const pad = navigator.getGamepads && Array.from(navigator.getGamepads()).find(Boolean);
    if (!pad) return;
    const next = {
      left: (pad.axes[0] || 0) < -0.35,
      right: (pad.axes[0] || 0) > 0.35,
      jump: !!pad.buttons[0]?.pressed,
      dodge: !!pad.buttons[1]?.pressed,
      attack: !!pad.buttons[2]?.pressed,
      parry: !!pad.buttons[3]?.pressed,
      heal: !!pad.buttons[4]?.pressed,
      skill1: !!pad.buttons[5]?.pressed,
      block: !!pad.buttons[6]?.pressed,
      skill2: !!pad.buttons[7]?.pressed,
      down: (pad.axes[1] || 0) > 0.5,
    };
    for (const action of Object.keys(next)) if (next[action] !== previousPad[action]) setInput(action, next[action]);
    previousPad = next;
  }

  function frame(now) {
    if (!active) return;
    const dt = Math.min(0.05, Math.max(0, (now - (lastFrame || now)) / 1000));
    lastFrame = now;
    pollGamepad();
    predict(dt);
    const snapshot = renderedSnapshot(now);
    if (snapshot && window.GKM) window.GKM.applyOnlineSnapshot(snapshot);
    frameHandle = requestAnimationFrame(frame);
  }

  function start(nextSocket, data) {
    stop(false);
    socket = nextSocket;
    active = true;
    connectionAlive = true;
    sequence = 0;
    matchMode = data.mode === "coop" ? "coop" : "pvp";
    localSlot = Number(data.localSlot) || 0;
    localTeam = data.players.find((player) => player.slot === localSlot)?.team || 0;
    snapshots.length = 0;
    pending.length = 0;
    for (const action of ACTIONS) input[action] = false;
    resultScreen.classList.add("hide");
    hideNotice();
    lobbyScreen.classList.add("hide");
    window.GKM.startOnlineMatch(data);
    sendTimer = setInterval(sendInput, 200);
    lastFrame = performance.now();
    frameHandle = requestAnimationFrame(frame);
  }

  function onSnapshot(snapshot) {
    if (!active || !snapshot || !Array.isArray(snapshot.players)) return;
    const receivedAt = performance.now();
    snapshots.push({ ...snapshot, receivedAt });
    while (snapshots.length > 16 || (snapshots[0] && receivedAt - snapshots[0].receivedAt > 800)) snapshots.shift();
    const authoritative = snapshot.players.find((player) => player.slot === localSlot);
    if (!authoritative) return;
    const processed = Number(authoritative.lastProcessedInput);
    while (pending.length && pending[0].sequence <= processed) pending.shift();
    if (!predicted || authoritative.state === "dead")
      predicted = { ...authoritative, jumpHeld: false, dodgeHeld: false };
    else {
      const error = Math.hypot(predicted.x - authoritative.x, predicted.y - authoritative.y);
      if (error > 140) {
        predicted.x = authoritative.x;
        predicted.y = authoritative.y;
        predicted.vx = authoritative.vx;
        predicted.vy = authoritative.vy;
      } else {
        predicted.x += (authoritative.x - predicted.x) * 0.22;
        predicted.y += (authoritative.y - predicted.y) * 0.22;
        predicted.vx += (authoritative.vx - predicted.vx) * 0.18;
        predicted.vy += (authoritative.vy - predicted.vy) * 0.18;
      }
      predicted.face = authoritative.face;
      predicted.state = authoritative.state;
    }
  }

  function onEnd(data) {
    if (!active) return;
    for (const action of ACTIONS) input[action] = false;
    sendInput();
    const won = matchMode === "coop" ? data.outcome === "players" : data.winnerTeam === localTeam;
    resultTitle.textContent =
      matchMode === "coop" ? (won ? "BOSS DEFEATED" : "PARTY FALLEN") : data.winnerTeam == null ? "DRAW" : won ? "VICTORY" : "DEFEAT";
    resultCopy.textContent =
      matchMode === "coop"
        ? won
          ? "Every knight sees the same victory. The gate back to the lobby is open."
          : "No living knight remained to complete a revival."
        : data.outcome === "forfeit"
          ? won
            ? "The opposing team did not reconnect within 30 seconds."
            : "Your team forfeited after a player remained disconnected for 30 seconds."
        : data.winnerTeam == null
          ? "No knight remains standing."
          : won
            ? "Your team rules the arena."
            : "Your team has fallen. Return stronger.";
    resultScreen.classList.remove("hide");
  }

  function showNotice(title, text, autoHide = 0) {
    clearTimeout(noticeTimer);
    noticeTitle.textContent = title;
    noticeText.textContent = text;
    notice.classList.remove("hide");
    if (autoHide) noticeTimer = setTimeout(hideNotice, autoHide);
  }

  function hideNotice() {
    clearTimeout(noticeTimer);
    noticeTimer = null;
    notice.classList.add("hide");
  }

  function onConnection(connected) {
    if (!active) return;
    connectionAlive = connected;
    if (connected)
      showNotice("CONNECTION RESTORED", "Rejoining your reserved match slot…", 2500);
    else
      showNotice("CONNECTION LOST", "Your slot is reserved for 30 seconds. Reconnecting automatically…");
  }

  function onPresence(data = {}) {
    if (!active || !data.username) return;
    if (data.expired)
      showNotice(
        `${data.username} DID NOT RETURN`,
        data.mode === "pvp"
          ? "The disconnected player's team forfeits the match."
          : "Co-op continues with the remaining knights.",
        4500,
      );
    else if (data.connected)
      showNotice(`${data.username} RECONNECTED`, "The knight has returned to the fight.", 3000);
    else
      showNotice(
        `${data.username} DISCONNECTED`,
        "Their match slot is reserved for 30 seconds while they reconnect.",
        4500,
      );
  }

  function onResumeExpired() {
    if (!active) return;
    stop(true);
    window.GKOnline?.resumeExpired();
  }

  function stop(showLobby = true) {
    active = false;
    clearInterval(sendTimer);
    sendTimer = null;
    cancelAnimationFrame(frameHandle);
    frameHandle = 0;
    predicted = null;
    snapshots.length = 0;
    pending.length = 0;
    previousPad = {};
    resultScreen?.classList.add("hide");
    hideNotice();
    if (window.GKM?.getOnlineState().active) window.GKM.stopOnlineMatch();
    if (showLobby) lobbyScreen?.classList.remove("hide");
  }

  document.getElementById("returnToOnlineLobby").addEventListener("click", () => {
    if (socket?.connected) socket.emit("match:return");
    stop(true);
    window.GKOnline?.returnToLobby();
  });

  if (window.GKM) window.GKM.onOnlineInput = setInput;
  window.GKMatch = {
    start,
    onSnapshot,
    onEnd,
    onConnection,
    onPresence,
    onResumeExpired,
    stop,
    get active() { return active; },
  };
})();
