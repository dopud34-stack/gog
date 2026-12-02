"use strict";

/* ==========================================================================
   GILDED KNIGHT — RUNTIME CONFIG  (the single place to set the server address)
   --------------------------------------------------------------------------
   Edit `serverUrl` below and nothing else:

   • Your own website build  → leave serverUrl as "" (empty string).
     The game then talks to the same origin it was served from.

   • CrazyGames build        → set serverUrl to your public HTTPS server, e.g.
       serverUrl: "https://gilded-knight.example.com"
     CrazyGames serves the game from *.crazygames.com, so the client must be
     told where your Node server lives. It MUST be https:// (WSS) and must have
     CrazyGames origins enabled in CORS (already handled server-side).

   Everything else (REST calls, Socket.IO, socket.io client) is derived from
   this one value. You can also override it at runtime with ?server=URL, which
   is handy for testing without rebuilding the zip.
   ========================================================================== */
(() => {
  const CONFIG = {
    // "" = same origin. The Railway server serves this game AND the online backend,
    // so whatever link players open is also where the game connects. For a CrazyGames
    // upload, put your Railway https:// address here (or test with ?server=https://...).
    serverUrl: "",
    // Base used for invite links. "" = derive from the current page URL.
    inviteBaseUrl: "",
    // Recommended true for CrazyGames so players always load the newest build.
    disableServiceWorker: true,
  };

  const query = typeof location !== "undefined" ? location.search || "" : "";
  const hash = typeof location !== "undefined" ? location.hash || "" : "";

  function param(name) {
    const re = new RegExp("[?&#]" + name + "=([^&#]*)");
    const m = re.exec(query) || re.exec(hash);
    return m ? decodeURIComponent(m[1]) : null;
  }

  const serverOverride = param("server");
  if (serverOverride) CONFIG.serverUrl = serverOverride;
  if (param("nosw") === "1") CONFIG.disableServiceWorker = true;

  const CG_HOST_RE = /(^|\.)(crazygames\.[a-z]{2,3}|crazygamesusercontent\.com)$/i;
  const isCrazyGamesHost =
    typeof location !== "undefined" && CG_HOST_RE.test(location.hostname || "");
  const forcedCrazyGames = param("cg") === "1";

  const serverUrl = String(CONFIG.serverUrl || "").replace(/\/+$/, "");

  const platform = {
    config: CONFIG,
    serverUrl,
    isCrazyGamesHost,
    // True once the CrazyGames SDK object exists, or when forced/hosted on CG.
    get isCrazyGames() {
      return !!(window.CrazyGames && window.CrazyGames.SDK) || isCrazyGamesHost || forcedCrazyGames;
    },
    apiUrl(path) {
      return serverUrl ? serverUrl + path : path;
    },
    // undefined tells the socket.io client to use the page origin.
    socketUrl() {
      return serverUrl || undefined;
    },
    inviteUrl(code) {
      const base = String(CONFIG.inviteBaseUrl || "").replace(/\/+$/, "");
      if (base) return base + (base.includes("?") ? "&" : "?") + "join=" + code;
      if (typeof location === "undefined") return "?join=" + code;
      return location.origin + location.pathname + "?join=" + code;
    },
    joinCodeFromUrl() {
      return param("join") || param("lobby") || param("code");
    },
  };

  window.GK_CONFIG = CONFIG;
  window.GKPlatform = platform;
})();
