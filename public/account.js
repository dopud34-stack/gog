"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const platform = window.GKPlatform || { apiUrl: (p) => p, isCrazyGames: false };
  const panel = $("accountScreen");
  const form = $("accountForm");
  const loginTab = $("accountLoginTab");
  const registerTab = $("accountRegisterTab");
  const emailRow = $("accountEmailRow");
  const message = $("accountMessage");
  const submit = $("accountSubmit");
  const signIn = $("accountSignIn");
  const pending = $("accountPending");
  const loggedIn = $("accountLoggedIn");
  const usernameLabel = $("accountUsername");
  const avatar = $("accountAvatar");
  const logout = $("accountLogout");
  const TOKEN_KEY = "gk_token";
  let mode = "login";
  let user = null;
  let token = null;
  let external = false;

  try {
    token = localStorage.getItem(TOKEN_KEY) || null;
  } catch {
    token = null;
  }

  function storeToken(value) {
    token = value || null;
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      // Storage may be unavailable (private mode / sandbox); keep it in memory.
    }
  }

  function setMessage(text, kind = "") {
    message.textContent = text || "";
    message.className = "account-message" + (kind ? " " + kind : "");
  }

  function setMode(next) {
    mode = next === "register" ? "register" : "login";
    loginTab.classList.toggle("active", mode === "login");
    registerTab.classList.toggle("active", mode === "register");
    emailRow.classList.toggle("hide", mode !== "register");
    submit.textContent = mode === "login" ? "SIGN IN" : "CREATE ACCOUNT";
    $("accountPassword").autocomplete =
      mode === "login" ? "current-password" : "new-password";
    setMessage("");
  }

  function renderUser() {
    const active = !!user;
    signIn.classList.toggle("hide", active || external);
    pending.classList.toggle("hide", !(external && !active));
    loggedIn.classList.toggle("hide", !active);
    usernameLabel.textContent = active ? user.username : "";
    const url = active ? user.avatarUrl : null;
    if (avatar) {
      if (url) {
        avatar.src = url;
        avatar.classList.remove("hide");
      } else {
        avatar.removeAttribute("src");
        avatar.classList.add("hide");
      }
    }
    if (logout) logout.classList.toggle("hide", external);
    document.documentElement.dataset.authenticated = active ? "true" : "false";
    window.dispatchEvent(new CustomEvent("gk:account-changed", { detail: { user } }));
  }

  function open(nextMode = "login") {
    if (external) return;
    setMode(nextMode);
    panel.classList.remove("hide");
    setTimeout(() => $("accountUsernameInput").focus(), 0);
  }

  function close() {
    panel.classList.add("hide");
    form.reset();
    setMessage("");
  }

  async function api(path, options = {}) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(platform.apiUrl(path), {
      credentials: "include",
      ...options,
      headers,
    });
    let body = null;
    if (response.status !== 204) {
      try {
        body = await response.json();
      } catch {
        body = null;
      }
    }
    if (!response.ok) {
      const error = new Error((body && body.error) || "The account server is unavailable.");
      error.status = response.status;
      throw error;
    }
    return body;
  }

  async function refresh() {
    if (!token) {
      user = null;
      renderUser();
      return user;
    }
    try {
      const body = await api("/api/auth/me");
      user = body.user;
    } catch (error) {
      user = null;
      if (error.status === 401) storeToken(null);
      else document.documentElement.dataset.accountServer = "offline";
    }
    renderUser();
    return user;
  }

  loginTab.addEventListener("click", () => setMode("login"));
  registerTab.addEventListener("click", () => setMode("register"));
  signIn.addEventListener("click", () => open("login"));
  $("accountClose").addEventListener("click", close);
  panel.addEventListener("click", (event) => {
    if (event.target === panel) close();
  });
  addEventListener("keydown", (event) => {
    if (event.code === "Escape" && !panel.classList.contains("hide")) close();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = $("accountUsernameInput").value.trim();
    const password = $("accountPassword").value;
    const email = $("accountEmail").value.trim();
    setMessage("");
    submit.disabled = true;
    try {
      const body = await api(`/api/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify(mode === "register" ? { username, password, email } : { username, password }),
      });
      storeToken(body.token);
      user = body.user;
      renderUser();
      close();
    } catch (error) {
      setMessage(error.message, "error");
    } finally {
      submit.disabled = false;
    }
  });

  logout.addEventListener("click", async () => {
    logout.disabled = true;
    if (window.GKOnline) await window.GKOnline.disconnect();
    try {
      await api("/api/auth/logout", { method: "POST", body: "{}" });
    } catch {
      // Clear the local account display even if the session already expired.
    }
    storeToken(null);
    user = null;
    renderUser();
    logout.disabled = false;
  });

  window.GKAccount = {
    get user() {
      return user;
    },
    get token() {
      return token;
    },
    get isExternal() {
      return external;
    },
    open,
    refresh,
    api,
    // Used by the CrazyGames integration to install an automatic identity.
    beginExternalLogin() {
      external = true;
      renderUser();
    },
    setSession(nextToken, nextUser) {
      external = true;
      storeToken(nextToken);
      user = nextUser || null;
      renderUser();
      return user;
    },
    endExternalLogin(errorMessage) {
      external = false;
      renderUser();
      if (errorMessage) setMessage(errorMessage, "error");
      // Restore any stored token session now that the external flow is over.
      refresh();
    },
    requireLogin(callback) {
      if (!user) {
        if (!external) open("login");
        return false;
      }
      if (typeof callback === "function") callback(user);
      return true;
    },
  };

  if (platform.isCrazyGames) {
    // On CrazyGames the SDK module logs the player in automatically; hide the
    // own sign-in affordance while that happens so our login screen is skipped.
    window.GKAccount.beginExternalLogin();
  } else {
    refresh();
  }
})();
