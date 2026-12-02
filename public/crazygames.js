"use strict";

/* ==========================================================================
   GILDED KNIGHT — CRAZYGAMES INTEGRATION
   --------------------------------------------------------------------------
   • Loads the CrazyGames HTML5 SDK (v3) only when running on CrazyGames, so
     your own website build is unaffected.
   • Calls SDK.init() before using any SDK module (required by SDK v3).
   • Signs the player in with their CrazyGames account. It sends the SDK's
     signed user TOKEN to your server, which verifies CrazyGames' signature.
     (The old build sent a plain user id that anyone could fake, and it also
      required `user.id`, which getUser() does not return.)
   • Invite links use the CrazyGames SDK (inviteLink / showInviteButton /
     getInviteParam) so friends land in the same lobby.
   • Instant Multiplayer: when CrazyGames launches the game straight into
     multiplayer, the player is put into a new private lobby automatically.
   • Fires the lifecycle hooks CrazyGames expects (loadingStop, gameplay
     start/stop, happytime after a match).
   ========================================================================== */
(() => {
  const platform = window.GKPlatform;
  const account = () => window.GKAccount;
  if (!platform) return;

  const CG_SDK_URL = "https://sdk.crazygames.com/crazygames-sdk-v3.js";
  const $ = (id) => document.getElementById(id);
  let started = false;
  let sdk = null;
  let loginInFlight = null;

  const safe = (fn) => {
    try {
      return fn && fn();
    } catch {
      return undefined;
    }
  };

  function detect() {
    if (window.CrazyGames && window.CrazyGames.SDK) return true;
    if (platform.isCrazyGamesHost) return true;
    try {
      const origins = window.location && window.location.ancestorOrigins;
      if (origins && Array.from(origins).some((o) => /crazygames\./i.test(o))) return true;
    } catch {
      /* cross-origin access can throw; ignore */
    }
    if (/crazygames\./i.test(document.referrer || "")) return true;
    return /[?&]cg=1/.test(location.search || "");
  }

  function loadSdk(timeoutMs = 9000) {
    if (window.CrazyGames && window.CrazyGames.SDK) return Promise.resolve(window.CrazyGames.SDK);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CrazyGames SDK timed out.")), timeoutMs);
      const script = document.createElement("script");
      script.src = CG_SDK_URL;
      script.async = true;
      script.dataset.gkCg = "1";
      script.onload = () => {
        clearTimeout(timer);
        if (window.CrazyGames && window.CrazyGames.SDK) resolve(window.CrazyGames.SDK);
        else reject(new Error("CrazyGames SDK did not initialise."));
      };
      script.onerror = () => {
        clearTimeout(timer);
        reject(new Error("CrazyGames SDK was blocked."));
      };
      document.head.appendChild(script);
    });
  }

  function isCrazyGamesEnv(S) {
    const env = safe(() => S.environment);
    return String((env && env.name) || env || "").toUpperCase().indexOf("CRAZYGAMES") === 0;
  }

  async function getCgUser(S) {
    try {
      return (await S.user.getUser()) || null;
    } catch {
      return null;
    }
  }

  function fail(msg) {
    const a = account();
    if (a && a.endExternalLogin) a.endExternalLogin(msg);
  }

  // Ask the SDK for a fresh signed token (valid ~1 hour); OUR server verifies it.
  async function serverLogin(S, cgUser) {
    const token = await S.user.getUserToken();
    const response = await fetch(platform.apiUrl("/api/auth/crazygames"), {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      // Only `token` is trusted. The other fields are used by a server in local test mode only.
      body: JSON.stringify({
        token,
        cgUserId: String(cgUser.id || cgUser.userId || cgUser.username || ""),
        username: String(cgUser.username || ""),
        avatarUrl: String(cgUser.profilePictureUrl || ""),
      }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error((data && data.error) || "CrazyGames login failed.");
    return data;
  }

  async function login(S, { prompt = false } = {}) {
    if (loginInFlight) return loginInFlight;
    loginInFlight = (async () => {
      if (S.user.isUserAccountAvailable === false) {
        fail("CrazyGames accounts are not available on this page.");
        return false;
      }
      let cgUser = await getCgUser(S);
      if (!cgUser && prompt) cgUser = await Promise.resolve(safe(() => S.user.showAuthPrompt())).catch(() => null);
      if (!cgUser) return false; // not logged in to CrazyGames; the Online button offers the prompt
      try {
        const data = await serverLogin(S, cgUser);
        const a = account();
        if (a && a.setSession) a.setSession(data.token, data.user);
        return true;
      } catch (error) {
        fail(error.message || "CrazyGames login failed.");
        return false;
      }
    })().finally(() => {
      loginInFlight = null;
    });
    return loginInFlight;
  }

  /* ------------------------------ gameplay events ------------------------------ */

  function wireGameplay(S) {
    const start = () => safe(() => S.game.gameplayStart());
    const stop = () => safe(() => S.game.gameplayStop());
    platform.cgGameplayStart = start;
    platform.cgGameplayStop = stop;
    platform.cgHappyTime = () => safe(() => S.game.happytime());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stop();
      else if (window.GKMatch && window.GKMatch.active) start();
    });
    addEventListener("gk:online-match-start", start);
    // The online result screen means the match is over.
    const result = $("onlineMatchResult");
    if (result && window.MutationObserver) {
      new MutationObserver(() => {
        if (!result.classList.contains("hide")) {
          stop();
          platform.cgHappyTime();
        }
      }).observe(result, { attributes: true, attributeFilter: ["class"] });
    }
  }

  /* ------------------------------ invites & friends ------------------------------ */

  function wireInvites(S) {
    const fallback = platform.inviteUrl.bind(platform);
    let shownFor = "";
    // online.js calls this whenever it draws a lobby's invite link.
    platform.inviteUrl = (code) => {
      if (shownFor !== code) {
        shownFor = code;
        safe(() => S.game.showInviteButton({ joinCode: code }));
      }
      return safe(() => S.game.inviteLink({ joinCode: code })) || fallback(code);
    };
    const lobbyScreen = $("onlineLobby");
    if (lobbyScreen && window.MutationObserver) {
      new MutationObserver(() => {
        if (lobbyScreen.classList.contains("hide")) {
          shownFor = "";
          safe(() => S.game.hideInviteButton());
        }
      }).observe(lobbyScreen, { attributes: true, attributeFilter: ["class"] });
    }
  }

  function waitFor(test, ms = 6000) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const poll = () => {
        if (test()) return resolve(true);
        if (Date.now() - t0 > ms) return resolve(false);
        setTimeout(poll, 150);
      };
      poll();
    });
  }

  async function instantMultiplayer() {
    const online = window.GKOnline;
    if (!online) return;
    await online.open();
    if (!(await waitFor(() => online.socket && online.socket.connected))) return;
    const priv = $("createLobbyPrivate");
    if (priv) priv.checked = true;
    $("showCreateLobby") && $("showCreateLobby").click();
    $("createLobby") && $("createLobby").click();
  }

  async function afterLogin(S) {
    if (!window.GKOnline || !account() || !account().user) return;
    const code = safe(() => S.game.getInviteParam("joinCode"));
    if (code) return window.GKOnline.joinByCode(String(code));
    if (safe(() => S.game.isInstantMultiplayer)) return instantMultiplayer();
  }

  // Player clicked Online but is not logged in to CrazyGames yet: show CrazyGames' own login popup.
  function wireOnlineButton(S) {
    document.addEventListener(
      "click",
      async (event) => {
        const button = event.target && event.target.closest && event.target.closest("#openOnline");
        if (!button || (account() && account().user)) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        if (await login(S, { prompt: true })) $("openOnline").click();
      },
      true,
    );
  }

  /* ---------------------------------- start up ---------------------------------- */

  async function init() {
    if (started) return;
    started = true;
    if (!detect()) return; // Not CrazyGames: keep the built-in login.

    const a = account();
    if (a && a.beginExternalLogin) a.beginExternalLogin();

    let S;
    try {
      S = await loadSdk();
      if (typeof S.init === "function") await S.init(); // SDK v3 must be initialised first
    } catch (error) {
      fail(error.message || "Could not load the CrazyGames SDK.");
      return;
    }
    sdk = S;
    platform.cg = S;

    if (!isCrazyGamesEnv(S)) {
      // SDK present but not a real CrazyGames session (e.g. local preview).
      if (a && a.endExternalLogin) a.endExternalLogin();
      return;
    }

    safe(() => S.game.loadingStop());
    wireGameplay(S);
    wireInvites(S);
    wireOnlineButton(S);

    // Player logs in on CrazyGames after the page loaded.
    safe(() =>
      S.user.addAuthListener(async (user) => {
        if (user && (await login(S))) afterLogin(S);
      }),
    );

    if (await login(S)) afterLogin(S);
  }

  window.GKCrazyGames = {
    get sdk() {
      return sdk;
    },
    get active() {
      return !!sdk && !!account() && account().isExternal;
    },
    init,
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
