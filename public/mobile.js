"use strict";
/* ==========================================================================
   GILDED KNIGHT — MOBILE RUNTIME
   Loads after game.js. Does nothing on desktop (GKM.mobile === false).
   game.js exposes a small bridge on window.GKM (press / release / ac / ...).
   ========================================================================== */
(() => {
  const G = window.GKM;
  if (!G || !G.mobile || !G.press) return;

  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const body = document.body;
  const stage = $("stage");
  const cv = $("c");
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const cap = window.Capacitor;
  const isNative = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
  const standalone =
    isNative ||
    (window.matchMedia && matchMedia("(display-mode: standalone)").matches) ||
    navigator.standalone === true;
  const isIOS =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

  /* ------------------------------ settings ------------------------------ */
  const LS = "gilded_mobile_v1";
  const cfg = { touchSize: 1, touchOpacity: 0.7, vibrate: true, showFps: false, renderMul: 1 };
  try {
    Object.assign(cfg, JSON.parse(localStorage.getItem(LS) || "{}"));
  } catch (e) {}
  cfg.touchSize = clamp(+cfg.touchSize || 1, 0.7, 1.4);
  cfg.touchOpacity = clamp(+cfg.touchOpacity || 0.7, 0.3, 1);
  cfg.renderMul = clamp(+cfg.renderMul || 1, 0.6, 1);
  const saveCfg = () => {
    try {
      localStorage.setItem(LS, JSON.stringify(cfg));
    } catch (e) {}
  };
  G.renderMul = cfg.renderMul;

  /* ------------------------------- helpers ------------------------------ */
  function toast(msg) {
    const d = document.createElement("div");
    d.className = "relic-toast";
    d.textContent = msg;
    stage.appendChild(d);
    setTimeout(() => d.remove(), 2200);
  }
  function buzz(ms) {
    if (cfg.vibrate && navigator.vibrate) {
      try {
        navigator.vibrate(ms);
      } catch (e) {}
    }
  }
  const isPortrait = () => innerHeight > innerWidth * 1.02;

  /* ------------------------------- layout ------------------------------- */
  function layout() {
    const sw = stage.clientWidth || innerWidth;
    const sh = stage.clientHeight || innerHeight;
    const f = clamp(Math.min(sh / 390, sw / 760), 0.9, 1.6);
    const ts = clamp(sh / 390, 0.85, 1.5) * cfg.touchSize;
    root.style.setProperty("--f", f.toFixed(3));
    root.style.setProperty("--ts", ts.toFixed(3));
    root.style.setProperty("--tOp", cfg.touchOpacity.toFixed(2));
    // letter-box the 16:9 canvas inside the full-screen stage
    const ar = cv.width / cv.height || 16 / 9;
    let w = sw,
      h = sw / ar;
    if (h > sh) {
      h = sh;
      w = sh * ar;
    }
    cv.style.width = w.toFixed(1) + "px";
    cv.style.height = h.toFixed(1) + "px";
    cv.style.left = ((sw - w) / 2).toFixed(1) + "px";
    cv.style.top = ((sh - h) / 2).toFixed(1) + "px";
    placeIdleStick();
  }
  G.onFit = layout;
  addEventListener("resize", layout);
  addEventListener("orientationchange", () => setTimeout(layout, 200));
  if (window.visualViewport) visualViewport.addEventListener("resize", layout);

  /* --------------------------- touch controls UI ------------------------ */
  const touch = $("touch");
  const zone = document.createElement("div");
  zone.id = "tzone";
  const stick = document.createElement("div");
  stick.id = "stick";
  stick.className = "idle";
  stick.innerHTML =
    '<i class="arr l">&#9664;</i><i class="arr r">&#9654;</i><i class="arr d">&#9660;</i><div class="knob"></div>';
  zone.appendChild(stick);
  touch.insertBefore(zone, touch.firstChild);
  const tr = document.createElement("div");
  tr.id = "tr";
  ["bj", "bd", "bp", "bb", "bh", "bs1", "bs2", "ba"].forEach((id) => {
    const b = $(id);
    if (b) tr.appendChild(b);
  });
  touch.appendChild(tr);
  touch.classList.remove("hide");
  const knob = stick.querySelector(".knob");
  const arrL = stick.querySelector(".arr.l");
  const arrR = stick.querySelector(".arr.r");
  const arrD = stick.querySelector(".arr.d");

  function ts() {
    return parseFloat(getComputedStyle(root).getPropertyValue("--ts")) || 1;
  }
  function placeIdleStick() {
    if (sp) return;
    const k = ts();
    const sal = parseFloat(getComputedStyle(root).getPropertyValue("--sal")) || 0;
    const zh = zone.clientHeight || innerHeight * 0.78;
    const x = Math.max(sal, 0) + 26 * k + 64 * k;
    const y = zh - (24 * k + 64 * k) - (parseFloat(getComputedStyle(root).getPropertyValue("--sab")) || 0);
    stick.style.left = x + "px";
    stick.style.top = y + "px";
    knob.style.transform = "";
  }

  // floating stick: the base appears under the thumb; sliding past its edge drags it along
  let sp = null;
  function setDir(name, key, want) {
    if (sp[name] === want) return;
    sp[name] = want;
    if (want) G.press(key);
    else G.release(key);
    if (name === "l") arrL.classList.toggle("on", want);
    if (name === "r") arrR.classList.toggle("on", want);
    if (name === "d") arrD.classList.toggle("on", want);
  }
  function stickMove(e) {
    const r = zone.getBoundingClientRect();
    const k = ts();
    const R = 56 * k;
    let dx = e.clientX - r.left - sp.ox;
    let dy = e.clientY - r.top - sp.oy;
    const dist = Math.hypot(dx, dy);
    const lim = R * 1.45;
    if (dist > lim) {
      const s = (dist - lim) / dist;
      sp.ox += dx * s;
      sp.oy += dy * s;
      dx = e.clientX - r.left - sp.ox;
      dy = e.clientY - r.top - sp.oy;
      stick.style.left = sp.ox + "px";
      stick.style.top = sp.oy + "px";
    }
    const kd = Math.hypot(dx, dy);
    const kx = kd > R ? (dx / kd) * R : dx;
    const ky = kd > R ? (dy / kd) * R : dy;
    knob.style.transform = "translate(" + kx.toFixed(1) + "px," + ky.toFixed(1) + "px)";
    const on = 14 * k;
    const off = 8 * k;
    setDir("l", "left", sp.l ? dx < -off : dx < -on);
    setDir("r", "right", sp.r ? dx > off : dx > on);
    setDir("d", "down", sp.d ? dy > 18 * k : dy > 34 * k);
  }
  function stickEnd() {
    if (!sp) return;
    setDir("l", "left", false);
    setDir("r", "right", false);
    setDir("d", "down", false);
    sp = null;
    stick.classList.add("idle");
    placeIdleStick();
  }
  zone.addEventListener("pointerdown", (e) => {
    if (sp) return;
    e.preventDefault();
    G.ac();
    try {
      zone.setPointerCapture(e.pointerId);
    } catch (err) {}
    const r = zone.getBoundingClientRect();
    const k = ts();
    const m = 64 * k;
    sp = {
      id: e.pointerId,
      ox: clamp(e.clientX - r.left, m, r.width - m * 0.4),
      oy: clamp(e.clientY - r.top, m * 0.9, r.height - m * 0.6),
      l: false,
      r: false,
      d: false,
    };
    stick.style.left = sp.ox + "px";
    stick.style.top = sp.oy + "px";
    stick.classList.remove("idle");
    buzz(6);
    stickMove(e);
  });
  zone.addEventListener("pointermove", (e) => {
    if (!sp || e.pointerId !== sp.id) return;
    e.preventDefault();
    stickMove(e);
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach((t) =>
    zone.addEventListener(t, (e) => {
      if (sp && e.pointerId === sp.id) stickEnd();
    }),
  );
  tr.querySelectorAll(".tb").forEach((b) =>
    b.addEventListener("pointerdown", () => buzz(b.id === "ba" ? 12 : 8)),
  );

  /* ------------------------------ UI state ------------------------------ */
  let lastUi = "";
  let lastTitle = "";
  let lastPhase = "";
  const titleEl = $("title");
  G.tick = (phase, paused, settingsOpen) => {
    const playing = phase === "intro" || phase === "fight";
    const ui = playing ? (paused || settingsOpen ? "paused" : "play") : "menu";
    if (ui !== lastUi) {
      lastUi = ui;
      body.dataset.ui = ui;
      if (ui !== "play") {
        stickEnd();
        tr.querySelectorAll(".tb.on").forEach((b) => b.classList.remove("on"));
        G.clearInputState();
      }
      updateWakeLock(ui === "play");
    }
    const t = titleEl.classList.contains("hide") ? "0" : "1";
    if (t !== lastTitle) {
      lastTitle = t;
      body.dataset.title = t;
    }
    if (phase !== lastPhase) {
      if (phase === "intro") tryFullscreen();
      lastPhase = phase;
    }
    if (playing && !paused && isPortrait()) G.openPause();
  };

  /* ------------------------ adaptive render resolution ------------------- */
  let slow = 0;
  G.onFps = (fps, phase, paused, settingsOpen) => {
    if (phase !== "fight" || paused || settingsOpen || document.hidden) {
      slow = 0;
      return;
    }
    slow = fps < 44 ? slow + 1 : 0;
    if (slow >= 4 && G.renderMul > 0.6) {
      slow = 0;
      G.renderMul = Math.max(0.6, +(G.renderMul - 0.15).toFixed(2));
      cfg.renderMul = G.renderMul;
      saveCfg();
      G.applyVideo();
      toast("Lowering render sharpness for smoother play");
    }
  };
  // choosing a graphics level again resets the automatic reduction
  document.addEventListener(
    "change",
    (e) => {
      if (e.target && e.target.id === "graphicsMode") {
        G.renderMul = 1;
        cfg.renderMul = 1;
        saveCfg();
      }
    },
    true,
  );

  /* ---------------------------- options additions ----------------------- */
  (function buildOptions() {
    const panel = document.querySelector("#settings .panel");
    const btns = panel && panel.querySelector(".btns");
    if (!panel || !btns) return;
    const sec = document.createElement("div");
    sec.className = "m-section";
    sec.innerHTML =
      "<h3>TOUCH CONTROLS</h3>" +
      '<label class="m-row">Button size<input id="mSize" type="range" min="70" max="140" step="5"></label>' +
      '<label class="m-row">Button opacity<input id="mOpac" type="range" min="30" max="100" step="5"></label>' +
      '<label class="m-row" id="mVibRow">Vibration<input id="mVib" type="checkbox"></label>' +
      "<h3>DISPLAY</h3>" +
      '<label class="m-row">Show FPS<input id="mFps" type="checkbox"></label>' +
      '<div class="m-row" id="mFsRow">Fullscreen<button id="mFs" class="go alt small" type="button">TOGGLE</button></div>' +
      '<div class="m-row" id="mInstRow" style="display:none">Install app<button id="mInst" class="go alt small" type="button">INSTALL</button></div>' +
      '<p class="m-note" id="mHint"></p>';
    panel.insertBefore(sec, btns);
    $("mSize").value = Math.round(cfg.touchSize * 100);
    $("mOpac").value = Math.round(cfg.touchOpacity * 100);
    $("mVib").checked = !!cfg.vibrate;
    $("mFps").checked = !!cfg.showFps;
    body.classList.toggle("show-fps", !!cfg.showFps);
    if (!navigator.vibrate) $("mVibRow").style.display = "none";
    if (standalone || !document.fullscreenEnabled) $("mFsRow").style.display = "none";
    $("mSize").addEventListener("input", (e) => {
      cfg.touchSize = clamp(+e.target.value / 100, 0.7, 1.4);
      layout();
    });
    $("mOpac").addEventListener("input", (e) => {
      cfg.touchOpacity = clamp(+e.target.value / 100, 0.3, 1);
      layout();
    });
    $("mVib").addEventListener("change", (e) => {
      cfg.vibrate = e.target.checked;
      if (cfg.vibrate) buzz(30);
    });
    $("mFps").addEventListener("change", (e) => {
      cfg.showFps = e.target.checked;
      body.classList.toggle("show-fps", cfg.showFps);
    });
    ["mSize", "mOpac", "mVib", "mFps"].forEach((id) =>
      $(id).addEventListener("change", saveCfg),
    );
    $("mFs").addEventListener("click", () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else tryFullscreen();
    });
    if (isIOS && !standalone)
      $("mHint").textContent =
        "Tip: for the full-screen app experience, tap Share, then Add to Home Screen.";
    // Android / Chrome install prompt
    let deferred = null;
    addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferred = e;
      $("mInstRow").style.display = "";
    });
    $("mInst").addEventListener("click", async () => {
      if (!deferred) return;
      deferred.prompt();
      try {
        await deferred.userChoice;
      } catch (e) {}
      deferred = null;
      $("mInstRow").style.display = "none";
    });
  })();

  // phones always render the 16:9 canvas; the resolution picker is hidden
  (function lockResolution() {
    const p = G.getProfile();
    if (p && p.resolution !== "1280x720") {
      p.resolution = "1280x720";
      G.saveProfile();
      G.applyVideo();
    }
  })();

  /* ---------------------- fullscreen / orientation / wake --------------- */
  function lockLandscape() {
    try {
      const so = screen.orientation;
      if (so && so.lock) so.lock("landscape").catch(() => {});
    } catch (e) {}
    try {
      const P = cap && cap.Plugins && cap.Plugins.ScreenOrientation;
      if (P && P.lock) P.lock({ orientation: "landscape" }).catch(() => {});
    } catch (e) {}
  }
  function tryFullscreen() {
    if (standalone || !document.fullscreenEnabled || document.fullscreenElement) return;
    try {
      const r = root.requestFullscreen({ navigationUI: "hide" });
      if (r && r.then) r.then(lockLandscape).catch(() => {});
    } catch (e) {}
  }
  lockLandscape();
  // native shells: hide the status bar for a true full-screen game
  try {
    const SB = cap && cap.Plugins && cap.Plugins.StatusBar;
    if (isNative && SB && SB.hide) SB.hide().catch(() => {});
  } catch (e) {}

  let wake = null;
  async function updateWakeLock(want) {
    try {
      if (want && !wake && navigator.wakeLock && !document.hidden) {
        wake = await navigator.wakeLock.request("screen");
        wake.addEventListener("release", () => {
          wake = null;
        });
      } else if (!want && wake) {
        await wake.release();
        wake = null;
      }
    } catch (e) {
      wake = null;
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && lastUi === "play") updateWakeLock(true);
  });

  /* --------------------------- gestures & misc -------------------------- */
  ["gesturestart", "gesturechange", "gestureend"].forEach((t) =>
    document.addEventListener(t, (e) => e.preventDefault()),
  );
  document.addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener("contextmenu", (e) => e.preventDefault());

  // Android hardware / gesture back button inside the native app
  (function nativeBack() {
    const App = cap && cap.Plugins && cap.Plugins.App;
    if (!App || !App.addListener) return;
    App.addListener("backButton", () => {
      if (lastUi === "play") return G.openPause();
      if (lastUi === "paused") {
        const s = $("settings");
        if (s && !s.classList.contains("hide")) return $("closeSettings").click();
        return G.closePause();
      }
      const open = document.querySelector(".sub-screen:not(.hide) .back-btn");
      if (open) return open.click();
      const s = $("settings");
      if (s && !s.classList.contains("hide")) return $("closeSettings").click();
      if (!titleEl.classList.contains("hide") && App.exitApp) App.exitApp();
    });
  })();

  /* ------------------------------ PWA / SW ------------------------------ */
  if (
    "serviceWorker" in navigator &&
    /^https?:$/.test(location.protocol) &&
    !isNative &&
    !/[?&]nosw=1/.test(location.search) &&
    !(window.GK_CONFIG && window.GK_CONFIG.disableServiceWorker) &&
    !(window.GKPlatform && window.GKPlatform.isCrazyGames)
  ) {
    addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    });
  }

  G.relabelTouch();
  layout();
})();
