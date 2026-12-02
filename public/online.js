"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const platform =
    window.GKPlatform ||
    {
      socketUrl: () => undefined,
      apiUrl: (p) => p,
      inviteUrl: (c) => "?join=" + c,
      joinCodeFromUrl: () => null,
    };
  const screen = $("onlineLobby");
  const browserPanel = $("lobbyBrowser");
  const createPanel = $("createLobbyPanel");
  const roomPanel = $("lobbyRoom");
  const startingPanel = $("lobbyStarting");
  const connection = $("onlineConnection");
  const browserMessage = $("lobbyBrowserMessage");
  const roomMessage = $("lobbyRoomMessage");
  const createMessage = $("createLobbyMessage");
  const HERO_PORTRAITS = {
    knight: "assets/hero.jpg",
    shadow: "assets/shadow.png",
    ronin: "assets/red_ronin.jpg",
    regal: "assets/metal_regal.jpg",
    wizard: "assets/wizard.jpg",
    killnux: "assets/killnux_portrait.png",
    wraithknight: "assets/wraithspike_portrait.png",
    stormbound: "assets/stormbound_portrait.png",
  };
  const HERO_NAMES = {
    knight: "Gilded Knight",
    shadow: "Shadow",
    ronin: "Crimson Ronin",
    regal: "Metal Regal",
    wizard: "Arcane Wizard",
    killnux: "Killnux",
    wraithknight: "Wraithspike Knight",
    stormbound: "Stormbound",
  };
  const BATTLEFIELDS = {
    sentinel: {
      boss: "Violet Sentinel",
      arena: "Moonlit Nave",
      image: "assets/boss.jpg",
    },
    art: {
      boss: "Artorias",
      arena: "Abysswalker Ruins",
      image: "assets/artorias_menu.png",
    },
    demon: {
      boss: "Shattered Demon",
      arena: "Volcanic Ruin",
      image: "assets/demon_arena_portrait.jpg",
    },
    shogun: {
      boss: "Infernal Shogun",
      arena: "Infernal Moon",
      image: "assets/infernal_shogun.jpg",
    },
    volturus: {
      boss: "Volturus",
      arena: "Stormlord Peak",
      image: "assets/boss5_selection.png",
    },
    wraith: {
      boss: "Obsidian Wraith",
      arena: "Wraith Moon",
      image: "assets/boss6_selection.png",
    },
    warden: {
      boss: "Embercrown Warden",
      arena: "Iridescent Court",
      image: "assets/boss7_selection.png",
    },
    spire: {
      boss: "Black Spire Knight",
      arena: "Gothic Eclipse",
      image: "assets/gothic_eclipse_arena.png",
    },
  };

  let socket = null;
  let lobby = null;
  let directory = [];
  let ping = null;
  let pingTimer = null;
  let socketClientPromise = null;
  let joining = false;

  function normalizeCode(value) {
    return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  }
  let pendingJoinCode = normalizeCode(platform.joinCodeFromUrl()) || null;

  function message(element, text, error = false) {
    element.textContent = text || "";
    element.classList.toggle("error", !!error);
  }
  const pingClass = (value) =>
    value == null ? "ping-unknown" : value < 80 ? "ping-good" : value < 150 ? "ping-warn" : "ping-bad";

  function showSection(name) {
    browserPanel.classList.toggle("hide", name !== "browser");
    createPanel.classList.toggle("hide", name !== "create");
    roomPanel.classList.toggle("hide", name !== "room");
    startingPanel.classList.toggle("hide", name !== "starting");
  }

  function emitAck(event, payload) {
    return new Promise((resolve, reject) => {
      if (!socket || !socket.connected) return reject(new Error("Not connected to the lobby server."));
      const timer = setTimeout(() => reject(new Error("The lobby server did not respond.")), 7000);
      const done = (result) => {
        clearTimeout(timer);
        if (!result || !result.ok) reject(new Error((result && result.error) || "Lobby request failed."));
        else resolve(result);
      };
      if (payload === undefined) socket.emit(event, done);
      else socket.emit(event, payload, done);
    });
  }

  function loadSocketClient() {
    if (typeof window.io === "function") return Promise.resolve();
    if (socketClientPromise) return socketClientPromise;
    socketClientPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "vendor/socket.io.min.js";
      script.onload = resolve;
      script.onerror = () => reject(new Error("Online services require the Node.js server."));
      document.head.appendChild(script);
    });
    return socketClientPromise;
  }

  async function ensureSocket() {
    if (socket) {
      if (!socket.connected) socket.connect();
      return socket;
    }
    try {
      await loadSocketClient();
    } catch (error) {
      connection.textContent = "SERVER OFFLINE";
      connection.className = "online-connection offline";
      message(browserMessage, error.message, true);
      return null;
    }

    socket = window.io(platform.socketUrl(), {
      transports: ["websocket", "polling"],
      autoConnect: false,
      // Send the bearer token on every (re)handshake so it works cross-origin
      // on CrazyGames where cookies are unavailable.
      auth: (cb) => cb({ token: window.GKAccount?.token || "" }),
    });
    socket.on("connect", () => {
      connection.textContent = "CONNECTED";
      connection.className = "online-connection connected";
      message(browserMessage, "");
      measurePing();
      window.GKMatch?.onConnection(true);
      clearInterval(pingTimer);
      pingTimer = setInterval(measurePing, 3000);
      socket.emit("lobby:list:request", (result) => {
        if (result && result.ok) {
          directory = result.lobbies;
          renderDirectory();
        }
      });
      consumePendingJoin();
    });
    socket.on("disconnect", () => {
      connection.textContent = "RECONNECTING";
      connection.className = "online-connection";
      clearInterval(pingTimer);
      window.GKMatch?.onConnection(false);
    });
    socket.on("connect_error", (error) => {
      connection.textContent = "AUTH REQUIRED";
      connection.className = "online-connection offline";
      if (error.message === "AUTH_REQUIRED") {
        message(browserMessage, "Your session expired. Sign in again.", true);
        if (window.GKAccount && !window.GKAccount.isExternal) window.GKAccount.open("login");
      } else {
        message(browserMessage, "Could not reach the lobby server.", true);
      }
    });
    socket.on("lobby:list", (list) => {
      directory = Array.isArray(list) ? list : [];
      renderDirectory();
    });
    socket.on("lobby:state", (state) => {
      lobby = state;
      if (window.GKMatch && window.GKMatch.active) return;
      showSection("room");
      renderRoom();
    });
    socket.on("lobby:kicked", (data) => {
      lobby = null;
      showSection("browser");
      message(browserMessage, (data && data.message) || "You were removed from the lobby.", true);
    });
    socket.on("lobby:starting", (state) => {
      lobby = state;
      showSection("starting");
      window.dispatchEvent(new CustomEvent("gk:online-match-start", { detail: state }));
    });
    socket.on("match:init", (data) => {
      if (!window.GKMatch || !window.GKM) return;
      window.GKMatch.start(socket, data);
    });
    socket.on("match:snapshot", (data) => window.GKMatch?.onSnapshot(data));
    socket.on("match:end", (data) => window.GKMatch?.onEnd(data));
    socket.on("match:presence", (data) => window.GKMatch?.onPresence(data));
    socket.on("match:resume-expired", (data) => window.GKMatch?.onResumeExpired(data));
    socket.on("security:warning", (data) => {
      message(roomMessage, data?.message || "Too many requests. Slow down.", true);
    });
    socket.on("account:banned", async (data) => {
      window.GKMatch?.stop(false);
      screen.classList.add("hide");
      await window.GKAccount?.refresh();
      window.GKModeration?.showBanned(data?.reason);
    });
    socket.connect();
    return socket;
  }

  function measurePing() {
    if (!socket || !socket.connected) return;
    const started = performance.now();
    socket.timeout(2500).emit("lobby:ping", Date.now(), (error) => {
      if (error) return;
      ping = Math.max(1, Math.round(performance.now() - started));
      $("onlinePing").textContent = `PING ${ping} MS`;
      $("onlinePing").className = `online-ping ${pingClass(ping)}`;
      socket.emit("presence:ping", ping);
      renderDirectory();
    });
  }

  async function open() {
    if (!window.GKAccount || !window.GKAccount.requireLogin()) return;
    screen.classList.remove("hide");
    showSection(lobby ? "room" : "browser");
    await ensureSocket();
  }

  async function leave() {
    if (lobby && socket && socket.connected) {
      try {
        await emitAck("lobby:leave");
      } catch {}
    }
    lobby = null;
    $("lobbyInviteRow").classList.add("hide");
    showSection("browser");
  }

  async function close() {
    await leave();
    screen.classList.add("hide");
  }

  function renderDirectory() {
    const list = $("lobbyList");
    list.replaceChildren();
    if (!directory.length) {
      const empty = document.createElement("div");
      empty.className = "lobby-empty";
      empty.innerHTML = "<span>☾</span><b>NO OPEN GATES</b><p>Create a lobby and become the first host.</p>";
      list.appendChild(empty);
      return;
    }
    for (const entry of directory) {
      const card = document.createElement("article");
      card.className = "lobby-list-card" + (entry.locked ? " locked" : "");
      const icon = entry.locked ? "🔒" : entry.mode === "pvp" ? "⚔" : "◆";
      card.innerHTML = `
        <div class="lobby-list-icon">${icon}</div>
        <div class="lobby-list-main">
          <b>${entry.hostName}'s Gate</b>
          <span>${entry.mode === "pvp" ? "ONLINE PVP" : "ONLINE CO-OP"}</span>
        </div>
        <div class="lobby-list-stat"><span>KNIGHTS</span><b>${entry.playerCount}/${entry.maxPlayers}</b></div>
        <div class="lobby-list-stat"><span>PING</span><b class="${pingClass(ping)}">${ping == null ? "--" : ping + " ms"}</b></div>
      `;
      const button = document.createElement("button");
      button.className = "go small";
      button.textContent = entry.locked ? "CODE REQUIRED" : entry.playerCount >= entry.maxPlayers ? "FULL" : "JOIN";
      button.disabled = entry.locked || entry.playerCount >= entry.maxPlayers;
      if (!button.disabled) button.addEventListener("click", () => joinLobby(entry.code));
      card.appendChild(button);
      list.appendChild(card);
    }
  }

  async function joinLobby(code) {
    message(browserMessage, "");
    try {
      const result = await emitAck("lobby:join", {
        code: String(code || "").trim().toUpperCase(),
        hero: $("createLobbyHero").value,
      });
      lobby = result.lobby;
      showSection("room");
      renderRoom();
      return true;
    } catch (error) {
      message(browserMessage, error.message, true);
      return false;
    }
  }

  // "Join directly into a lobby": an invite link carries ?join=CODE. Once the
  // player is authenticated and the socket is live, drop them straight in.
  async function consumePendingJoin() {
    if (!pendingJoinCode || joining) return;
    if (!window.GKAccount || !window.GKAccount.user) return;
    const sock = await ensureSocket();
    if (!sock || !sock.connected) return;
    joining = true;
    const code = pendingJoinCode;
    pendingJoinCode = null;
    screen.classList.remove("hide");
    const ok = await joinLobby(code);
    joining = false;
    if (!ok) showSection(lobby ? "room" : "browser");
  }

  function renderRoom() {
    if (!lobby || !window.GKAccount || !window.GKAccount.user) return;
    const me = lobby.players.find((player) => player.id === window.GKAccount.user.id);
    if (!me) return;
    const isHost = lobby.hostUserId === me.id;
    $("copyLobbyCode").textContent = lobby.code;
    $("lobbyInviteLink").value = platform.inviteUrl(lobby.code);
    $("lobbyModeBadge").textContent = lobby.mode === "pvp" ? "ONLINE PVP" : "ONLINE CO-OP";
    $("lobbyPrivacy").textContent = lobby.isPrivate ? "🔒 PRIVATE" : "◉ PUBLIC";
    $("lobbyPrivacy").disabled = !isHost;
    $("hostModeWrap").classList.toggle("hide", !isHost);
    $("lobbyModeSelect").value = lobby.mode;
    $("lobbyHeroSelect").value = me.hero;
    $("toggleReady").textContent = me.ready ? "✓ READY" : "READY";
    $("toggleReady").classList.toggle("is-ready", me.ready);
    $("startOnlineGame").classList.toggle("hide", !isHost);
    $("startOnlineGame").disabled = !lobby.canStart;
    renderMatchPicker(isHost);

    const slots = $("lobbyPlayerSlots");
    slots.replaceChildren();
    slots.classList.toggle("slots-many", lobby.maxPlayers > 2);
    for (let slot = 0; slot < lobby.maxPlayers; slot++) {
      const player = lobby.players.find((candidate) => candidate.slot === slot);
      const card = document.createElement("article");
      const team = player ? player.team : lobby.mode === "pvp" ? slot % 2 : 0;
      card.className = `online-player-slot team-${team + 1}` + (player ? " occupied" : " vacant");
      if (!player) {
        card.innerHTML = `
          <div class="player-portrait empty-portrait"><span>?</span></div>
          <div class="player-slot-copy"><span>PLAYER ${slot + 1}</span><b>AWAITING KNIGHT</b><small>The gate is open</small></div>
        `;
      } else {
        const portrait = HERO_PORTRAITS[player.hero] || HERO_PORTRAITS.knight;
        card.innerHTML = `
          <div class="player-portrait" style="background-image:url('${portrait}')">
            ${player.avatarUrl ? `<img class="slot-avatar" src="${player.avatarUrl}" alt="" referrerpolicy="no-referrer" />` : ""}
            ${player.ready ? '<span class="ready-check">✓</span>' : ""}
          </div>
          <div class="player-slot-copy">
            <span>PLAYER ${slot + 1}${player.isHost ? " · HOST" : ""}${lobby.mode === "pvp" ? " · TEAM " + (player.team === 0 ? "GOLD" : "BLUE") : ""}</span>
            <b>${player.username}</b>
            <small>${HERO_NAMES[player.hero] || player.hero} · ${player.ready ? "READY" : "PREPARING"}</small>
          </div>
          <span class="player-ping ${pingClass(player.ping)}">${player.ping == null ? "--" : player.ping + " ms"}</span>
        `;
        if (isHost && !player.isHost) {
          card.classList.add("has-kick");
          const kick = document.createElement("button");
          kick.className = "kick-player";
          kick.textContent = "KICK";
          kick.addEventListener("click", async () => {
            try {
              await emitAck("lobby:kick", { userId: player.id });
            } catch (error) {
              message(roomMessage, error.message, true);
            }
          });
          card.appendChild(kick);
        }
        if (lobby.mode === "pvp") {
          const teamButton = document.createElement("button");
          teamButton.className = "team-switch team-" + (player.team + 1);
          teamButton.textContent = player.team === 0 ? "GOLD TEAM" : "BLUE TEAM";
          teamButton.disabled = player.id !== me.id;
          if (!teamButton.disabled) {
            teamButton.title = "Switch team";
            teamButton.addEventListener("click", async () => {
              try {
                await emitAck("lobby:team", { team: player.team === 0 ? 1 : 0 });
              } catch (error) {
                message(roomMessage, error.message, true);
              }
            });
          }
          card.appendChild(teamButton);
        }
        if (player.id !== me.id) {
          const report = document.createElement("button");
          report.className = "report-player";
          report.type = "button";
          report.textContent = "REPORT";
          report.addEventListener("click", () =>
            window.GKModeration?.openReport(player.id, player.username),
          );
          card.appendChild(report);
        }
      }
      slots.appendChild(card);
    }
  }

  function renderMatchPicker(isHost) {
    const isPvp = lobby.mode === "pvp";
    const selected = isPvp ? lobby.arena : lobby.boss;
    $("matchPickerKicker").textContent = isPvp ? "PVP BATTLEFIELD" : "CO-OP ENCOUNTER";
    $("matchPickerTitle").textContent = isPvp ? "CHOOSE THE ARENA" : "CHOOSE THE BOSS";
    $("matchPickerHint").textContent = isHost
      ? "Host selection · changing it clears ready states"
      : "Host is choosing · selection updates live";
    const options = $("matchPickerOptions");
    options.replaceChildren();
    for (const [id, item] of Object.entries(BATTLEFIELDS)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "match-picker-option" + (selected === id ? " selected" : "");
      button.disabled = !isHost;
      button.style.backgroundImage = `linear-gradient(0deg, rgba(4,3,8,.92), rgba(4,3,8,.08) 72%), url('${item.image}')`;
      const label = isPvp ? item.arena : item.boss;
      button.innerHTML = `<span>${label}</span>${selected === id ? '<i>✓</i>' : ""}`;
      if (isHost) {
        button.addEventListener("click", async () => {
          if (selected === id) return;
          try {
            await emitAck("lobby:settings", isPvp ? { arena: id } : { boss: id });
          } catch (error) {
            message(roomMessage, error.message, true);
          }
        });
      }
      options.appendChild(button);
    }
  }

  $("openOnline").addEventListener("click", open);
  $("onlineBack").addEventListener("click", close);
  $("showCreateLobby").addEventListener("click", () => {
    showSection("create");
    message(createMessage, "");
  });
  $("cancelCreateLobby").addEventListener("click", () => showSection("browser"));
  $("joinCode").addEventListener("input", (event) => {
    event.target.value = event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  });
  $("joinCode").addEventListener("keydown", (event) => {
    if (event.code === "Enter") {
      event.preventDefault();
      joinLobby(event.currentTarget.value);
    }
  });
  $("joinByCode").addEventListener("click", () => joinLobby($("joinCode").value));
  $("createLobby").addEventListener("click", async () => {
    message(createMessage, "");
    try {
      const result = await emitAck("lobby:create", {
        mode: $("createLobbyMode").value,
        hero: $("createLobbyHero").value,
        isPrivate: $("createLobbyPrivate").checked,
      });
      lobby = result.lobby;
      showSection("room");
      renderRoom();
    } catch (error) {
      message(createMessage, error.message, true);
    }
  });
  $("copyLobbyCode").addEventListener("click", async () => {
    if (!lobby) return;
    try {
      await navigator.clipboard.writeText(lobby.code);
      message(roomMessage, "Join code copied.");
    } catch {
      message(roomMessage, `Join code: ${lobby.code}`);
    }
  });
  $("inviteLobby").addEventListener("click", async () => {
    if (!lobby) return;
    const row = $("lobbyInviteRow");
    const link = $("lobbyInviteLink");
    link.value = platform.inviteUrl(lobby.code);
    row.classList.toggle("hide");
    if (!row.classList.contains("hide")) {
      try {
        await navigator.clipboard.writeText(link.value);
        message(roomMessage, "Invite link copied to clipboard.");
      } catch {
        message(roomMessage, "Share this invite link with a friend.");
      }
    }
  });
  $("copyInviteLink").addEventListener("click", async () => {
    const link = $("lobbyInviteLink");
    link.select();
    try {
      await navigator.clipboard.writeText(link.value);
      message(roomMessage, "Invite link copied to clipboard.");
    } catch {
      message(roomMessage, link.value);
    }
  });
  $("leaveLobby").addEventListener("click", leave);
  $("lobbyHeroSelect").addEventListener("change", async (event) => {
    try {
      await emitAck("lobby:hero", { hero: event.target.value });
    } catch (error) {
      message(roomMessage, error.message, true);
    }
  });
  $("toggleReady").addEventListener("click", async () => {
    const me = lobby && window.GKAccount && lobby.players.find((player) => player.id === window.GKAccount.user.id);
    if (!me) return;
    try {
      await emitAck("lobby:ready", { ready: !me.ready });
    } catch (error) {
      message(roomMessage, error.message, true);
    }
  });
  $("lobbyPrivacy").addEventListener("click", async () => {
    if (!lobby) return;
    try {
      await emitAck("lobby:settings", { isPrivate: !lobby.isPrivate });
    } catch (error) {
      message(roomMessage, error.message, true);
    }
  });
  $("lobbyModeSelect").addEventListener("change", async (event) => {
    try {
      await emitAck("lobby:settings", { mode: event.target.value });
    } catch (error) {
      message(roomMessage, error.message, true);
    }
  });
  $("startOnlineGame").addEventListener("click", async () => {
    try {
      await emitAck("lobby:start");
    } catch (error) {
      message(roomMessage, error.message, true);
    }
  });

  // React to login (own site or CrazyGames auto-login) to honour an invite link.
  addEventListener("gk:account-changed", () => {
    consumePendingJoin();
  });

  window.GKOnline = {
    open,
    joinByCode(code) {
      pendingJoinCode = normalizeCode(code) || null;
      return consumePendingJoin();
    },
    returnToLobby() {
      screen.classList.remove("hide");
      showSection("room");
      renderRoom();
    },
    resumeExpired() {
      lobby = null;
      screen.classList.remove("hide");
      showSection("browser");
      message(browserMessage, "The 30-second reconnect window expired.", true);
      socket?.emit("lobby:list:request", (result) => {
        if (result?.ok) {
          directory = result.lobbies;
          renderDirectory();
        }
      });
    },
    get socket() {
      return socket;
    },
    async disconnect() {
      if (window.GKMatch) window.GKMatch.stop(false);
      await leave();
      screen.classList.add("hide");
      if (socket) {
        socket.disconnect();
        socket = null;
      }
      clearInterval(pingTimer);
    },
  };

  consumePendingJoin();
})();