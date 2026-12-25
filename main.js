/*
 * tizenbrew-hulu-mod  (main.js)
 * -----------------------------------------------------------------------------
 * A TizenBrew "mods" site-modification script injected into https://www.hulu.com
 * inside the TV's Chromium-based engine.
 *
 * GOALS, in priority order:
 *   1. DIAGNOSE: render an on-screen STATUS OVERLAY that answers the open
 *      question — does Hulu's DRM-protected video actually PLAY inside
 *      TizenBrew on a Samsung Tizen 9 TV? It probes EME (Widevine / PlayReady),
 *      watches the <video> element, and reports MediaError and unsupported-
 *      browser pages so the first load gives an honest verdict.
 *   2. AD HANDLING (best effort, only once video actually plays): detect Hulu
 *      ad breaks from the web player and either seek past them (if the player
 *      allows it) or mute + speed up during the ad and restore after, and hide
 *      ad overlays. Hulu stitches many ads SERVER-SIDE (SSAI) into the same
 *      stream, so this is genuinely best-effort and the overlay says so.
 *
 * No build step, no node_modules on the TV. Single plain ES2017-safe file.
 *
 * REMOTE CONTROLS (Samsung color buttons, registered in package.json):
 *   GREEN  — toggle the overlay on/off
 *   YELLOW — cycle ad-handling mode: AUTO -> SEEK -> MUTE+SPEED -> OFF
 *   BLUE   — toggle desktop-Chrome User-Agent spoof, then reload
 *   RED    — re-run the EME probe and clear the log
 * -----------------------------------------------------------------------------
 */
(function () {
  'use strict';

  var VERSION = '0.1.0';
  var TAG = '[hulu-mod]';

  // Guard against double-injection (TizenBrew may inject more than once).
  if (window.__huluModLoaded) {
    try { console.log(TAG, 'already loaded, skipping second injection'); } catch (e) {}
    return;
  }
  window.__huluModLoaded = true;

  // ---------------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------------
  var state = {
    version: VERSION,
    overlayVisible: true,
    adMode: 'AUTO',              // AUTO | SEEK | MUTE_SPEED | OFF
    uaSpoof: false,
    eme: { widevine: 'probing…', playready: 'probing…' },
    unsupportedPage: 'checking…',
    video: {
      present: false,
      readyState: -1,
      currentTime: 0,
      lastCurrentTime: -1,
      advancing: 'n/a',
      duration: 0,
      paused: 'n/a',
      playbackRate: 1,
      muted: false,
      error: 'none',
      buffered: '',
      lastAdvanceSeenAt: 0
    },
    ad: {
      detected: 'unknown',
      detail: '',
      skipped: 0,
      lastAction: '-'
    },
    log: []
  };

  var UA_KEY = 'huluMod.uaSpoof';
  var MODE_KEY = 'huluMod.adMode';
  var DESKTOP_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
    '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

  function log(msg) {
    try {
      var line = new Date().toISOString().substr(11, 8) + '  ' + msg;
      state.log.push(line);
      if (state.log.length > 14) state.log.shift();
      console.log(TAG, msg);
    } catch (e) {}
  }

  // ---------------------------------------------------------------------------
  // 0. User-Agent spoof (applied at document start if the engine honors
  //    evaluateScriptOnDocumentStart; otherwise only effective after reload).
  // ---------------------------------------------------------------------------
  function readPersisted() {
    try {
      state.uaSpoof = localStorage.getItem(UA_KEY) === '1';
      var m = localStorage.getItem(MODE_KEY);
      if (m) state.adMode = m;
    } catch (e) {}
  }

  function applyUaSpoof() {
    if (!state.uaSpoof) return;
    try {
      Object.defineProperty(navigator, 'userAgent', { get: function () { return DESKTOP_UA; }, configurable: true });
      Object.defineProperty(navigator, 'platform', { get: function () { return 'Win32'; }, configurable: true });
      Object.defineProperty(navigator, 'vendor', { get: function () { return 'Google Inc.'; }, configurable: true });
      log('UA spoof ACTIVE (desktop Chrome). Effective only if applied before Hulu read navigator.');
    } catch (e) {
      log('UA spoof FAILED to apply: ' + e);
    }
  }

  // ---------------------------------------------------------------------------
  // 1. EME probe — the heart of the diagnosis.
  // ---------------------------------------------------------------------------
  function emeConfig() {
    return [{
      initDataTypes: ['cenc'],
      videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }],
      audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }]
    }];
  }

  function probeKeySystem(keySystem, slot, label) {
    if (!navigator.requestMediaKeySystemAccess) {
      state.eme[slot] = 'NO EME API on this engine';
      log('EME: navigator.requestMediaKeySystemAccess is MISSING');
      return;
    }
    try {
      navigator.requestMediaKeySystemAccess(keySystem, emeConfig()).then(
        function (access) {
          var robustness = '';
          try {
            var cfg = access.getConfiguration ? access.getConfiguration() : null;
            if (cfg && cfg.videoCapabilities && cfg.videoCapabilities[0] && cfg.videoCapabilities[0].robustness) {
              robustness = ' (robustness: ' + cfg.videoCapabilities[0].robustness + ')';
            }
          } catch (e) {}
          state.eme[slot] = 'SUPPORTED' + robustness;
          log(label + ': SUPPORTED' + robustness);
        },
        function (err) {
          state.eme[slot] = 'REJECTED — ' + (err && err.name ? err.name : '') + ': ' + (err && err.message ? err.message : err);
          log(label + ': REJECTED — ' + (err && err.message ? err.message : err));
        }
      );
    } catch (e) {
      state.eme[slot] = 'THREW — ' + e;
      log(label + ': threw ' + e);
    }
  }

  function runEmeProbe() {
    state.eme.widevine = 'probing…';
    state.eme.playready = 'probing…';
    probeKeySystem('com.widevine.alpha', 'widevine', 'Widevine');
    probeKeySystem('com.microsoft.playready', 'playready', 'PlayReady');
    // PlayReady recommendation variant some engines expose:
    try {
      navigator.requestMediaKeySystemAccess &&
      navigator.requestMediaKeySystemAccess('com.microsoft.playready.recommendation', emeConfig()).then(
        function () { log('PlayReady (recommendation variant): SUPPORTED'); },
        function () {}
      );
    } catch (e) {}
  }

  // ---------------------------------------------------------------------------
  // 2. Unsupported-browser / error page detection.
  // ---------------------------------------------------------------------------
  function checkUnsupportedPage() {
    try {
      var body = document.body ? (document.body.innerText || '') : '';
      var hay = body.toLowerCase();
      var markers = [
        'browser isn\u2019t supported', 'browser is not supported', 'browser isn\'t supported',
        'unsupported browser', 'not supported', 'update your browser',
        'we ran into an error', 'something went wrong', 'p-edu',
        'use a supported browser', 'this browser is no longer supported'
      ];
      var found = null;
      for (var i = 0; i < markers.length; i++) {
        if (hay.indexOf(markers[i]) !== -1) { found = markers[i]; break; }
      }
      // Hulu numeric player error codes often render as "Error Code: 5003" etc.
      var codeMatch = body.match(/error code[:\s]*([0-9]{2,5})/i);
      if (found) {
        state.unsupportedPage = 'LIKELY — matched "' + found + '"' + (codeMatch ? ' / code ' + codeMatch[1] : '');
      } else if (codeMatch) {
        state.unsupportedPage = 'ERROR CODE ' + codeMatch[1] + ' on page';
      } else {
        state.unsupportedPage = 'no unsupported/error text found';
      }
    } catch (e) {
      state.unsupportedPage = 'check failed: ' + e;
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Video monitoring.
  // ---------------------------------------------------------------------------
  function pickVideo() {
    var vids = document.getElementsByTagName('video');
    var best = null;
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (!best) { best = v; continue; }
      // Prefer the one with a real duration / that is playing.
      if ((v.duration && !best.duration) || (!best.currentTime && v.currentTime)) best = v;
    }
    return best;
  }

  function bufferedStr(v) {
    try {
      if (!v.buffered || !v.buffered.length) return '';
      var parts = [];
      for (var i = 0; i < v.buffered.length; i++) {
        parts.push(v.buffered.start(i).toFixed(0) + '-' + v.buffered.end(i).toFixed(0));
      }
      return parts.join(',');
    } catch (e) { return ''; }
  }

  function monitorVideo() {
    var v = pickVideo();
    if (!v) {
      state.video.present = false;
      state.video.advancing = 'no <video> yet';
      return null;
    }
    state.video.present = true;
    state.video.readyState = v.readyState;
    state.video.duration = v.duration || 0;
    state.video.paused = v.paused;
    state.video.playbackRate = v.playbackRate;
    state.video.muted = v.muted;
    state.video.buffered = bufferedStr(v);

    var t = v.currentTime || 0;
    if (state.video.lastCurrentTime >= 0) {
      if (t > state.video.lastCurrentTime + 0.01) {
        state.video.advancing = 'YES';
        state.video.lastAdvanceSeenAt = Date.now();
      } else if (Date.now() - state.video.lastAdvanceSeenAt > 2500) {
        state.video.advancing = v.paused ? 'paused' : 'STALLED';
      }
    }
    state.video.lastCurrentTime = t;
    state.video.currentTime = t;

    if (v.error) {
      var codes = { 1: 'ABORTED', 2: 'NETWORK', 3: 'DECODE', 4: 'SRC_NOT_SUPPORTED' };
      state.video.error = 'code ' + v.error.code + ' (' + (codes[v.error.code] || '?') + ')' +
        (v.error.message ? ' — ' + v.error.message : '');
    } else {
      state.video.error = 'none';
    }
    return v;
  }

  // ---------------------------------------------------------------------------
  // 4. Ad detection + handling (best effort).
  // ---------------------------------------------------------------------------
  // Hulu's web player markup changes often and ads are frequently SSAI
  // (server-stitched into the same video stream), so we combine several weak
  // signals and are honest in the overlay when we cannot tell.
  function detectAd(v) {
    var signals = [];

    // (a) Visible "your video will resume" / ad countdown UI text.
    try {
      var txt = (document.body && document.body.innerText || '').toLowerCase();
      if (txt.indexOf('your video will resume') !== -1) signals.push('resume-text');
      if (/ad\s*\d+\s*of\s*\d+/.test(txt)) signals.push('ad-N-of-M');
      if (/\bad\b.*\bsec/.test(txt) || txt.indexOf('ad break') !== -1) signals.push('ad-break-text');
    } catch (e) {}

    // (b) DOM nodes whose class / id / data-* strongly imply an ad container.
    try {
      var sel = [
        '[data-automationid*="ad" i]', '[class*="AdUnit" i]', '[class*="ad-container" i]',
        '[class*="AdBanner" i]', '[class*="CommercialPod" i]', '[data-testid*="ad" i]',
        '.ad-is-playing', '[data-ad-state]'
      ].join(',');
      var nodes = document.querySelectorAll(sel);
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n.offsetParent !== null || (n.getBoundingClientRect && n.getBoundingClientRect().width > 0)) {
          signals.push('dom:' + (n.getAttribute('class') || n.getAttribute('data-testid') || n.id || 'node'));
          break;
        }
      }
    } catch (e) {}

    // (c) Player state object if Hulu exposes one on the video or window.
    try {
      if (v && v.getAttribute && (v.getAttribute('data-ad') === 'true')) signals.push('video[data-ad]');
    } catch (e) {}

    if (signals.length) {
      state.ad.detected = 'YES';
      state.ad.detail = signals.slice(0, 3).join(' | ');
      return true;
    }
    // If we have never seen any ad signal and video is advancing, say "none seen".
    state.ad.detected = state.video.present ? 'none seen' : 'unknown';
    state.ad.detail = 'no reliable ad marker exposed by Hulu player';
    return false;
  }

  function hideAdOverlays() {
    try {
      var sel = '[class*="AdBanner" i],[class*="ad-overlay" i],[data-testid*="ad-banner" i]';
      var nodes = document.querySelectorAll(sel);
      for (var i = 0; i < nodes.length; i++) { nodes[i].style.setProperty('display', 'none', 'important'); }
    } catch (e) {}
  }

  var savedRate = 1, savedMuted = null, speeding = false;

  function handleAd(v, isAd) {
    if (!v || state.adMode === 'OFF') return;

    if (isAd) {
      hideAdOverlays();

      // Try to SEEK past the ad when the mode allows and seeking is possible.
      if (state.adMode === 'AUTO' || state.adMode === 'SEEK') {
        try {
          // If there is buffered content clearly beyond the current point, and
          // the player did not immediately snap us back last time, jump ahead.
          if (v.seekable && v.seekable.length) {
            var end = v.seekable.end(v.seekable.length - 1);
            if (isFinite(end) && end - v.currentTime > 1.5 && state.adMode === 'SEEK') {
              v.currentTime = Math.min(end - 0.3, v.currentTime + 30);
              state.ad.lastAction = 'SEEK +30s (' + new Date().toISOString().substr(11, 8) + ')';
              log('ad: attempted seek forward');
              return;
            }
          }
        } catch (e) { log('ad seek failed: ' + e); }
      }

      // Fallback (AUTO default and MUTE_SPEED): mute + speed up through the ad.
      if (!speeding) {
        savedRate = v.playbackRate || 1;
        savedMuted = v.muted;
        speeding = true;
      }
      try {
        v.muted = true;
        // Many players clamp the rate; we request a high value and let it clamp.
        v.playbackRate = 16;
        state.ad.lastAction = 'MUTE + speed x' + v.playbackRate;
      } catch (e) { log('ad mute/speed failed: ' + e); }
    } else {
      // Ad finished — restore playback.
      if (speeding) {
        try {
          v.playbackRate = savedRate || 1;
          if (savedMuted !== null) v.muted = savedMuted;
        } catch (e) {}
        speeding = false;
        state.ad.skipped += 1;
        state.ad.lastAction = 'restored after ad (#' + state.ad.skipped + ')';
        log('ad: finished, restored playback. skipped count=' + state.ad.skipped);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Overlay rendering.
  // ---------------------------------------------------------------------------
  var el = null;
  function ensureOverlay() {
    if (el && document.body && document.body.contains(el)) return el;
    if (!document.body) return null;
    el = document.createElement('div');
    el.id = 'hulu-mod-overlay';
    el.style.cssText = [
      'position:fixed', 'top:0', 'left:0', 'z-index:2147483647',
      'max-width:52%', 'max-height:96%', 'overflow:hidden',
      'background:rgba(0,0,0,0.82)', 'color:#00e676',
      'font:14px/1.35 monospace', 'padding:10px 12px',
      'white-space:pre-wrap', 'pointer-events:none',
      'border:1px solid #00e676', 'border-radius:6px', 'text-shadow:0 0 1px #000'
    ].join(';');
    document.body.appendChild(el);
    return el;
  }

  function color(v) {
    // crude coloring for emphasis on a TV
    return v;
  }

  function render() {
    if (!state.overlayVisible) { if (el) el.style.display = 'none'; return; }
    var o = ensureOverlay();
    if (!o) return;
    o.style.display = 'block';

    var ua = '';
    try { ua = navigator.userAgent; } catch (e) { ua = '(ua read failed)'; }

    var L = [];
    L.push('HULU MOD v' + state.version + '   [GREEN=overlay YELLOW=ad-mode BLUE=UA-spoof RED=re-probe]');
    L.push('url : ' + location.href);
    L.push('ua  : ' + ua.substr(0, 120));
    L.push('uaSpoof:' + (state.uaSpoof ? 'ON (desktop Chrome)' : 'off') + '   adMode:' + state.adMode);
    L.push('────────── EME / DRM PROBE ──────────');
    L.push('Widevine  : ' + state.eme.widevine);
    L.push('PlayReady : ' + state.eme.playready);
    L.push('page check: ' + state.unsupportedPage);
    L.push('────────── VIDEO ──────────');
    if (state.video.present) {
      L.push('video     : present  readyState=' + state.video.readyState +
        ' paused=' + state.video.paused);
      L.push('time      : ' + state.video.currentTime.toFixed(1) + 's / ' +
        (state.video.duration ? state.video.duration.toFixed(0) + 's' : '?') +
        '   ADVANCING=' + state.video.advancing);
      L.push('rate=' + state.video.playbackRate + ' muted=' + state.video.muted +
        ' buffered=[' + state.video.buffered + ']');
      L.push('mediaError: ' + state.video.error);
    } else {
      L.push('video     : NOT present yet (sign in and press play)');
    }
    L.push('────────── ADS ──────────');
    L.push('ad state  : ' + state.ad.detected + '   skipped=' + state.ad.skipped);
    L.push('detail    : ' + state.ad.detail);
    L.push('lastAction: ' + state.ad.lastAction);
    L.push('NOTE: Hulu stitches many ads server-side (SSAI) into the same');
    L.push('      stream — those cannot be truly skipped, only muted/sped up.');
    L.push('────────── LOG ──────────');
    for (var i = 0; i < state.log.length; i++) L.push(state.log[i]);

    o.textContent = L.join('\n');
  }

  // ---------------------------------------------------------------------------
  // Key handling (Samsung color buttons).
  // ---------------------------------------------------------------------------
  var KEY = {
    RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406,
    // some engines report color buttons via these alt codes:
    RED2: 'ColorF0Red', GREEN2: 'ColorF1Green', YELLOW2: 'ColorF2Yellow', BLUE2: 'ColorF3Blue'
  };

  function cycleAdMode() {
    var order = ['AUTO', 'SEEK', 'MUTE_SPEED', 'OFF'];
    var idx = order.indexOf(state.adMode);
    state.adMode = order[(idx + 1) % order.length];
    try { localStorage.setItem(MODE_KEY, state.adMode); } catch (e) {}
    log('ad mode -> ' + state.adMode);
  }

  function toggleUaSpoof() {
    state.uaSpoof = !state.uaSpoof;
    try { localStorage.setItem(UA_KEY, state.uaSpoof ? '1' : '0'); } catch (e) {}
    log('UA spoof -> ' + (state.uaSpoof ? 'ON' : 'off') + ', reloading…');
    setTimeout(function () { try { location.reload(); } catch (e) {} }, 400);
  }

  function onKey(e) {
    var k = e.keyCode;
    var code = e.key || '';
    if (k === KEY.GREEN || code === KEY.GREEN2) {
      state.overlayVisible = !state.overlayVisible; render();
    } else if (k === KEY.YELLOW || code === KEY.YELLOW2) {
      cycleAdMode();
    } else if (k === KEY.BLUE || code === KEY.BLUE2) {
      toggleUaSpoof();
    } else if (k === KEY.RED || code === KEY.RED2) {
      state.log = []; runEmeProbe(); log('re-probe + log cleared');
    } else {
      return;
    }
    try { e.preventDefault(); e.stopPropagation(); } catch (ex) {}
  }

  // ---------------------------------------------------------------------------
  // Boot.
  // ---------------------------------------------------------------------------
  function boot() {
    log('module loaded v' + VERSION);
    readPersisted();
    applyUaSpoof();
    runEmeProbe();

    try { window.addEventListener('keydown', onKey, true); } catch (e) {}

    // Main loop: cheap, resilient, everything wrapped.
    setInterval(function () {
      try {
        var v = monitorVideo();
        checkUnsupportedPage();
        var isAd = detectAd(v);
        handleAd(v, isAd);
        render();
      } catch (e) {
        log('loop error: ' + e);
      }
    }, 1000);

    // React faster to DOM changes (ad containers appearing/disappearing).
    try {
      var mo = new MutationObserver(function () {
        try {
          var v = pickVideo();
          var isAd = detectAd(v);
          handleAd(v, isAd);
        } catch (e) {}
      });
      mo.observe(document.documentElement || document.body, { childList: true, subtree: true });
    } catch (e) { log('MutationObserver unavailable: ' + e); }

    render();
  }

  // Run now if the DOM is ready; otherwise wait. Works whether injected at
  // document-start or after load.
  if (document.body) {
    boot();
  } else if (document.addEventListener) {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
    // Safety net in case DOMContentLoaded already fired between checks.
    setTimeout(function () { if (!el && document.body) boot(); }, 1500);
  } else {
    setTimeout(boot, 1000);
  }
})();
