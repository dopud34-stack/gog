"use strict";

/* Device detection runs before first paint so the phone layout never flashes. */
(() => {
  const ua = navigator.userAgent || "";
  const query = location.search || "";
  const touchMac = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1;
  const coarse =
    window.matchMedia &&
    matchMedia("(pointer:coarse)").matches &&
    matchMedia("(hover:none)").matches;
  const mobile =
    !/[?&]mobile=0/.test(query) &&
    (/[?&]mobile=1/.test(query) ||
      /Android|iPhone|iPad|iPod|Mobile/i.test(ua) ||
      touchMac ||
      coarse ||
      !!window.Capacitor);
  const bridge = (window.GKM = { mobile, renderMul: 1 });
  bridge.uScale = (width, height) => Math.max(0.5, Math.min(width / 960, height / 540));
  if (mobile) document.documentElement.classList.add("mobile");
})();
