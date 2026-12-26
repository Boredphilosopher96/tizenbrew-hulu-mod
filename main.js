/*
 * Hulu TV mod for TizenBrew. Plain ES2017, no build step. MIT.
 *
 * Runs inside Hulu's own Samsung TV web app. It never reads the screen to guess what is an ad: every playback
 * change comes from Hulu's own player state machine. Offsets like [@2133319] are byte offsets into the george.js
 * build this was written against (app 1.190.0, build c1900564a6a0). Hooks are found by method name, so other
 * builds work as long as the names survive; when a name is gone that feature turns itself off and says so.
 *
 * DRM, licences, sign-in and subscription checks are not touched.
 */
(function () {
  'use strict';

  var VERSION = '1.0.0';
  var isTop = false;
  try { isTop = window.top === window.self; } catch (e) { isTop = false; }
  if (!isTop) return;                                   // TizenBrew injects into every frame
  if (!/(^|\.)hulu\.com$/.test(location.hostname) && !window.__HULU_MOD_TEST__) return;
  if (window.__huluTvMod) return;                       // ...and possibly more than once
  var mod = window.__huluTvMod = { version: VERSION };
  var T0 = Date.now();

  // ------------------------------------------------------------------ helpers
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function clean(s) {                                   // short, and never any query strings / tokens
    s = String(s === undefined || s === null ? '' : s).replace(/[?#][^\s"')]*/g, '').replace(/\s+/g, ' ');
    return s.length > 170 ? s.slice(0, 167) + '...' : s;
  }
  var info = { jsError: '', mediaError: '', playError: '', modError: '', bootError: '', loadError: '' };
  function modErr(where, e) { info.modError = clean(where + ': ' + (e && e.message || e)); }
  function guard(where, fn) {
    return function () { try { return fn.apply(this, arguments); } catch (e) { modErr(where, e); } };
  }
  window.addEventListener('error', guard('onerror', function (ev) {
    if (ev && ev.target && ev.target !== window && ev.target.tagName) {
      // webapis.js is a TV system file; Hulu copes without it once the shims are in
      if (ev.target.tagName === 'SCRIPT' && !/webapis\.js$/.test(ev.target.src)) info.loadError = clean('script failed: ' + String(ev.target.src).split('/').pop());
      else if (ev.target.tagName === 'SCRIPT') shims['webapis.js'] = 'not served';
      return;
    }
    info.jsError = clean(ev.message || (ev.error && ev.error.message));
  }), true);
  window.addEventListener('unhandledrejection', guard('onrejection', function (ev) {
    info.jsError = clean('promise: ' + (ev.reason && ev.reason.message || ev.reason));
  }));

  // ----------------------------------------------------------------- settings
  var KEY = 'huluTvMod.settings', TOTAL = 'huluTvMod.totals';
  var DEFAULTS = {
    adMode: 'auto', promoMode: 'auto', liveMute: true, hidePauseAds: true,
    introMode: 'auto', recapMode: 'ask', creditsMode: 'off', stillWatching: true,
    speed: 1, speedStep: 0.25, maxBitrate: 0,
    clock: false, clock12: true, clockHidePlaying: false,
    dim: true, dimAfter: 60, dimLevel: 0.7, toasts: true, stats: false
  };
  var cfg = Object.assign({}, DEFAULTS), listeners = {};
  try {
    var saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    Object.keys(DEFAULTS).forEach(function (k) { if (typeof saved[k] === typeof DEFAULTS[k]) cfg[k] = saved[k]; });
  } catch (e) { modErr('settings', e); }
  cfg.speed = Math.min(2, Math.max(0.5, cfg.speed)) || 1;
  function setCfg(k, v) {
    cfg[k] = v;
    try { localStorage.setItem(KEY, JSON.stringify(cfg)); } catch (e) { modErr('save', e); }
    (listeners[k] || []).forEach(function (f) { guard('cfg ' + k, f)(v); });
  }
  function onCfg(k, f) { (listeners[k] = listeners[k] || []).push(f); }

  var count = { ads: 0, ms: 0, totalAds: 0, totalMs: 0 };
  try { Object.assign(count, JSON.parse(localStorage.getItem(TOTAL) || '{}')); count.ads = 0; count.ms = 0; } catch (e) { /* fresh */ }
  function countAd(ms) {
    ms = Number(ms) || 0;
    count.ads++; count.ms += ms; count.totalAds = (count.totalAds || 0) + 1; count.totalMs = (count.totalMs || 0) + ms;
    try { localStorage.setItem(TOTAL, JSON.stringify({ totalAds: count.totalAds, totalMs: count.totalMs })); } catch (e) { /* full */ }
  }

  // ------------------------------------------------------- platform API shims
  // TizenBrew lacks some privileges Hulu's app has, so these calls can throw. The unguarded ones stop Hulu booting:
  //   webapis.productinfo.getModel()        [@185455]  while the bundle loads
  //   tizen.systeminfo.getCapability()      [@185367]  while the bundle loads
  //   tvinputdevice.getSupportedKeys()      [@1086617] while the bundle loads
  //   getRequestedAppControl().appControl   [@5074271] app start
  //   productinfo.isUdPanelSupported()      [@1075648] every playlist request
  // The real call always runs first; the fallback is only used if it is missing or throws.
  // getDuid/getUuid/getTIFA/filesystem call sites are already inside try/catch and are left alone. Hulu then makes
  // and stores its own random device id [@1069288].
  var shims = {};
  function put(obj, name, value) {
    try { obj[name] = value; } catch (e) { /* read-only */ }
    if (obj[name] !== value) { try { Object.defineProperty(obj, name, { value: value, configurable: true, writable: true }); } catch (e) { /* sealed */ } }
    return obj[name] === value;
  }
  function safeCall(root, space, name, fallback) {
    var obj = root[space];
    if (!obj) { obj = {}; put(root, space, obj); }
    var real = obj[name], label = space + '.' + name;
    function fn() {
      if (typeof real === 'function') {
        try { return real.apply(obj, arguments); } catch (e) { shims[label] = e && e.name || 'threw'; }
      } else shims[label] = 'missing';
      return fallback.apply(null, arguments);
    }
    if (put(obj, name, fn)) return;
    var derived = Object.create(obj);                   // sealed host object: put a thin wrapper in front of it
    try { Object.defineProperty(derived, name, { value: fn, configurable: true, writable: true }); } catch (e) { /* no */ }
    if (!put(root, space, derived)) shims[label] = 'COULD NOT SHIM';
  }
  var KEYS = { ChannelUp: 427, ChannelDown: 428, ColorF1Green: 404, ColorF3Blue: 406 };
  var KEY_TABLE = Object.assign({ MediaPlayPause: 10252, MediaRewind: 412, MediaFastForward: 417, MediaPlay: 415, MediaPause: 19, MediaStop: 413, MediaTrackPrevious: 10232, MediaTrackNext: 10233 }, KEYS);
  for (var d = 0; d < 10; d++) KEY_TABLE[d] = 48 + d;

  function looks4k() {
    try { return window.screen.width >= 3840 || (window.MediaSource && MediaSource.isTypeSupported('video/mp4; codecs="hvc1.2.4.L153.B0"; width=3840; height=2160')); } catch (e) { return false; }
  }
  var shimmed = false;
  function installShims() {
    if (shimmed) return;
    shimmed = true;
    if (!window.webapis) { put(window, 'webapis', {}); shims.webapis = 'missing'; }
    if (!window.tizen) { put(window, 'tizen', {}); shims.tizen = 'missing'; }
    var w = window.webapis, t = window.tizen;
    safeCall(w, 'productinfo', 'getModel', function () { return undefined; });       // app then uses its default "Tizen"
    safeCall(w, 'productinfo', 'isUdPanelSupported', looks4k);
    if (w.avinfo && w.avinfo.isHdrTvSupport) safeCall(w, 'avinfo', 'isHdrTvSupport', function () { return true; }); // app's own default [@350242]
    safeCall(t, 'systeminfo', 'getCapability', function (k) {
      var m = /Tizen (\d+\.\d+)/.exec(navigator.userAgent);
      return /platform\.version$/.test(k) && m ? m[1] : undefined;
    });
    safeCall(t, 'systeminfo', 'getPropertyValue', function (p, ok, err) { if (err) setTimeout(function () { err({ name: 'Unavailable' }); }, 0); });
    safeCall(t, 'systeminfo', 'addPropertyValueChangeListener', function () { return 0; });
    safeCall(t, 'tvinputdevice', 'getSupportedKeys', function () { return Object.keys(KEY_TABLE).map(function (n) { return { name: n, code: KEY_TABLE[n] }; }); });

    var app = t.application || {}, realGet = app.getCurrentApplication;
    if (!t.application) put(t, 'application', app);
    put(app, 'getCurrentApplication', function () {
      var cur = null;
      try { cur = realGet.apply(app, arguments); } catch (e) { shims['application.getCurrentApplication'] = e.name || 'threw'; }
      cur = cur || { appInfo: { id: '' }, exit: function () { history.back(); } };
      var realReq = cur.getRequestedAppControl;
      put(cur, 'getRequestedAppControl', function () {
        var r = null, why = 'empty';
        try { r = realReq.apply(cur, arguments); } catch (e) { why = e.name || 'threw'; }
        if (r && r.appControl) return r;
        shims['application.getRequestedAppControl'] = why;
        return { appControl: { data: [] } };
      });
      return cur;
    });
  }
  function registerKeys() {
    Object.keys(KEYS).forEach(function (k) { try { window.tizen.tvinputdevice.registerKey(k); } catch (e) { /* not on this remote */ } });
  }

  // boot.js sets window.hboot: $WEBAPIS/webapis.js has had its chance by then, and nothing of Hulu's app has run yet.
  function onHboot() {
    guard('shims', installShims)();
    guard('keys', registerKeys)();
  }
  if (window.hboot) onHboot();
  else {
    Object.defineProperty(window, 'hboot', {
      configurable: true, enumerable: true, get: function () { return undefined; },
      set: function (v) { Object.defineProperty(window, 'hboot', { configurable: true, enumerable: true, writable: true, value: v }); onHboot(); }
    });
  }

  // ------------------------------------------------------------------- hooks
  // Hulu's classes live in a closed webpack bundle. Its compiled classes do `proto.method = function`, so a
  // temporary setter on Object.prototype for a unique method name hands us the class as it is defined. Setters are
  // non-enumerable, step aside for anything else, and are all removed as soon as the bundle has finished evaluating.
  var hooks = {}, LABEL = { ads: 'ad breaks', adChoice: 'ad choice', psm: 'player state', control: 'playback control', skip: 'intro/recap', idle: 'still watching', pauseAd: 'pause ads', settings: 'app settings' };
  Object.keys(LABEL).forEach(function (k) { hooks[k] = null; });   // null = waiting, true = found, false = missing
  var bundleSeen = false, traps = {};
  var psm = null, pc = null, settings = null, PassiveProto = null;

  function trap(name, opts) {
    traps[name] = opts;
    Object.defineProperty(Object.prototype, name, {
      configurable: true, enumerable: false, get: function () { return undefined; },
      set: function (v) {
        if (typeof v !== 'function') { if (v !== undefined) define(this, name, v); return; }
        var out = v, mine = opts.exports || has(this, 'constructor');
        if (mine) {
          try { if (opts.wrap) out = opts.wrap(v, this) || v; } catch (e) { modErr('hook ' + name, e); out = v; }
          var self = this;
          if (!bundleSeen) { bundleSeen = true; Promise.resolve().then(bundleDone); }
          if (opts.after) opts.pending = self;
          if (opts.hook && !opts.after) hooks[opts.hook] = true;
        }
        define(this, name, out);
      }
    });
  }
  function define(o, k, v) { Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true }); }
  function bundleDone() {
    Object.keys(traps).forEach(function (n) {
      delete Object.prototype[n];
      var o = traps[n];
      if (o.after && o.pending) {
        try { hooks[o.hook] = o.after(o.pending) === true; } catch (e) { modErr('hook ' + n, e); hooks[o.hook] = false; }
      }
    });
    Object.keys(hooks).forEach(function (k) { if (hooks[k] === null) hooks[k] = false; });
    guard('quality', applyQuality)();
    if (ui.isOpen()) ui.render();
  }
  function fnsOn(o, names) { return names.every(function (n) { return typeof o[n] === 'function'; }); }

  // --- ad breaks: PassiveBreakSegment.onEnterBreak [@2133319]
  // Hulu's own code takes {shouldSkipPod:true} here (used when an interactive ad earns an ad-free break): it marks
  // the pod watched and calls skipAdAndJumpToNextSegment [@2136937] for each ad. After the last ad the next
  // ContentSegment gets START_SEGMENT and seeks the player to its own start (onBeginContent [@2108211]).
  // If the viewer had scrubbed across the pod it goes to their target instead.
  function rawSeg(seg) { return seg && seg._state && seg._state.segment || {}; }
  function modeOf(seg) {        // same split as the app's own _isBreak [@2142650]: VIDEO/PREROLL/POSTROLL/BUMPER are not ads
    var t = rawSeg(seg).content_type;
    return t === 1 || t === 3 || t === 4 || t === 8 ? cfg.promoMode : cfg.adMode;
  }
  var lastPod = { id: null, at: 0 };
  function noteSkip(seg) {
    var s = rawSeg(seg), now = Date.now();
    countAd(s.duration);
    if (lastPod.id !== s.pod_id || now - lastPod.at > 4000) {
      var ms = s.group_total_break_duration || s.duration || 0;
      toast('Skipped ad break' + (ms > 0 ? ' (' + Math.round(ms / 1000) + ' s)' : ''));
    }
    lastPod.id = s.pod_id; lastPod.at = now;
  }
  trap('onEnterBreak', {
    hook: 'ads',
    after: function (p) {
      if (p.className !== 'PassiveBreakSegment' || !fnsOn(p, ['skipAdAndJumpToNextSegment', 'markViewed', 'startBreakGracePeriod', 'isPodLastBreak', 'transitionToNextSegment'])) return false;
      PassiveProto = p;
      var orig = p.onEnterBreak;
      p.onEnterBreak = function (e) {
        var skip = false;
        try {
          var mode = modeOf(this);
          skip = mode === 'auto' || !!(e && e.shouldSkipPod);
          if (skip) { e = Object.assign({}, e, { shouldSkipPod: true }); noteSkip(this); }
          else if (mode === 'ask') askSkip(this);
        } catch (err) { modErr('ad enter', err); }
        return orig.call(this, e);
      };
      // BaseBreakSegment.isEnabled [@2053010]: "must a seek stop at this pod?" - not if we would skip it anyway.
      var base = Object.getPrototypeOf(p);
      if (base && base.className === 'BaseBreakSegment' && has(base, 'isEnabled')) {
        var en = base.isEnabled;
        base.isEnabled = function () { return modeOf(this) === 'auto' ? false : en.apply(this, arguments); };
      }
      return true;
    }
  });
  // --- "choose your ad" cards: InteractiveBreakSegment.onEnter [@2116470]
  trap('onInteractiveAdResult', {
    hook: 'adChoice',
    after: function (p) {
      if (p.className !== 'InteractiveBreakSegment' || !fnsOn(p, ['onEnter', 'isPodLastBreak', 'transitionToNextSegment'])) return false;
      var orig = p.onEnter;
      p.onEnter = function (e) {
        if (!PassiveProto || modeOf(this) !== 'auto') return orig.apply(this, arguments);
        this.returnSegmentName = e && e.returnSegmentName;
        this.returnSegmentPosition = e && e.returnSegmentPosition;
        this.startBreakGracePeriod();
        noteSkip(this);
        return PassiveProto.skipAdAndJumpToNextSegment.call(this, { transitionType: 'START_SEGMENT', shouldSkipPod: true });
      };
      return true;
    }
  });
  // --- player state machine: PlayerStateMachine._handlePlatformPlayerEvent [@2017673]. Read only.
  trap('_handlePlatformPlayerEvent', {
    hook: 'psm',
    wrap: function (orig) {
      return function (a, type, ev) {
        psm = this;
        if (/ERROR|NOT_FOUND|DISCONNECTED/.test(type)) guard('player event', function () {
          var x = ev && ev.dopplerError;
          info.mediaError = clean(type + ' ' + (ev && ev.message || '') + (x && x.category ? ' [' + x.category + '/' + x.classification + ']' : ''));
        })();
        return orig.apply(this, arguments);
      };
    }
  });
  // --- PlaybackController [@1805294]: errors and end credits, via playerStateDidChange
  trap('playUpNextEntity', {
    hook: 'control',
    after: function (p) {
      if (!fnsOn(p, ['playerStateDidChange', 'getEntityController', 'getViewDelegate', 'skipCurrentRegion'])) return false;
      var orig = p.playerStateDidChange;
      p.playerStateDidChange = function (type, d) {
        pc = this;
        if (type === 'PLAYBACK_FAILED') info.playError = clean([d && d.title, d && (d.debugMessage || d.message), d && d.vx_code].filter(Boolean).join(' - '));
        var r = orig.apply(this, arguments);
        if (type === 'PLAYBACK_END_CREDITS_HIT' && cfg.creditsMode === 'auto') setTimeout(guard('credits', skipCredits), 0);
        return r;
      };
      return true;
    }
  });
  function skipCredits() {      // only to the next episode of the same series, and only if autoplay is on in the profile
    if (!pc || pc.isLive() || !pc.getEntityController().isAutoplaySameSeries()) return;
    var v = pc.getViewDelegate();
    toast('Skipped credits');
    if (v && typeof v.playNext === 'function') v.playNext('UPNEXT_SELECTION'); else pc.playUpNextEntity('UPNEXT_SELECTION');
  }
  // --- intro / recap: PlayerViewModel.skippableControllableRegionEntered(type) [@4391140], then the app's skipCurrentRegion [@1798088]
  var regionsDone = new WeakSet();
  trap('skippableControllableRegionEntered', {
    hook: 'skip',
    wrap: function (orig) {
      return function (type) {
        var self = this, args = arguments, recap = type === 'Recap', mode = recap ? cfg.recapMode : cfg.introMode, region = null;
        if (mode === 'off') return undefined;
        try { region = this.getPlaybackController().getEntityController().getCurrentSkippableRegion(); } catch (e) { modErr('region', e); }
        // Rewinding into an intro that was already skipped once shows Hulu's button instead of fighting the viewer.
        if (mode !== 'auto' || !region || regionsDone.has(region)) return orig.apply(this, args);
        regionsDone.add(region);
        setTimeout(function () {
          try { self.getPlaybackController().skipCurrentRegion(); toast(recap ? 'Skipped recap' : 'Skipped intro'); }
          catch (e) { modErr('region skip', e); orig.apply(self, args); }
        }, 0);
        return undefined;
      };
    }
  });
  // --- "Still there?": idle handler showIdleDialog(payload, onConfirmed, idleMs) [@4355426]
  trap('showIdleDialog', {
    hook: 'idle',
    wrap: function (orig) {
      return function (payload, confirmed) {
        if (!cfg.stillWatching || typeof confirmed !== 'function') return orig.apply(this, arguments);
        setTimeout(function () { confirmed(); toast('Still watching: answered yes'); }, 0);
        return undefined;
      };
    }
  });
  // --- pause-screen ads: PauseAdContainer.checkAdRequirements [@4501834]
  trap('checkAdRequirements', {
    hook: 'pauseAd',
    wrap: function (orig) { return function () { return cfg.hidePauseAds ? false : orig.apply(this, arguments); }; }
  });
  // --- app settings store [@928917]; "hulu-george-max-bitrate" is read for each new video [@1784039]
  trap('getAllLevelsSettings', { hook: 'settings', exports: true, wrap: function (orig, ex) { settings = ex; } });
  // --- "restart app" after a decode error needs filesystem + alarm privileges [@1076387]; reload the page instead
  trap('restartWithDeeplink', {
    wrap: function (orig) { return function () { try { return orig.apply(this, arguments); } catch (e) { location.reload(); } }; }
  });
  function applyQuality() {
    if (!settings || !fnsOn(settings, ['setSetting', 'removeSetting'])) { hooks.settings = false; return; }
    if (cfg.maxBitrate > 0) settings.setSetting('hulu-george-max-bitrate', cfg.maxBitrate, 'LOCAL');
    else settings.removeSetting('hulu-george-max-bitrate', 'LOCAL');
  }
  onCfg('maxBitrate', applyQuality);

  // ------------------------------------------------------- playback follow-up
  function curSeg() {
    try { return psm && psm.states && psm.states[psm.getCurrentState()] || null; } catch (e) { return null; }
  }
  function isLive() { try { return !!(psm && psm.isLive()); } catch (e) { return false; } }
  function inAd(seg) { try { return !!(seg && seg.isBreak() && seg.isPlaying()); } catch (e) { return false; } }

  function skipPod(seg) {
    seg.onEnterBreak({ shouldSkipPod: true, returnSegmentName: seg.returnSegmentName, returnSegmentPosition: seg.returnSegmentPosition });
  }
  var ask = null;
  function askSkip(seg) {
    if (ask && ask.pod === rawSeg(seg).pod_id && Date.now() < ask.until) return;
    ask = { pod: rawSeg(seg).pod_id, until: Date.now() + 12000 };
    toast('Ad break - press OK to skip', 12000, true);
  }
  function askActive() { return !!ask && Date.now() < ask.until && inAd(curSeg()); }
  function askAccept() { ask = null; ui.clearToast(); skipPod(curSeg()); }

  var hold = null;              // set only while the app's own state says an ad is playing and it could not be skipped
  function holdAd(v, fast) {
    if (!v) return;
    if (hold && hold.v !== v) releaseAd();
    if (!hold) { hold = { v: v, muted: v.muted, fast: fast }; v.muted = true; toast(fast ? 'Ad muted and sped up' : 'Live ad muted'); }
    applySpeed(v);
  }
  function releaseAd() {
    if (!hold) return;
    var h = hold; hold = null;
    if (!h.muted) h.v.muted = false;
    applySpeed(h.v);
  }

  var adTry = null;
  function followAds(v) {
    if (hooks.ads !== true) return;                     // unknown app build: never touch playback
    var seg = curSeg();
    if (!inAd(seg)) {
      if (seg && seg.isContentSegment && seg.isContentSegment()) adTry = null;
      releaseAd();
      return;
    }
    if (modeOf(seg) !== 'auto') { releaseAd(); return; }
    var now = Date.now(), live = seg.className === 'LiveBreakSegment';
    if (!adTry || adTry.seg !== seg) adTry = { seg: seg, at: now, tried: 0 };
    if (live) {
      // A live ad can only be jumped when the viewer is far enough behind live for its end to exist already.
      var last = seg, n = 0, edge = psm.getContextValue('liveWindow');
      while (last && !last.isPodLastBreak() && n++ < 60) last = psm.states[last.getNextSegmentName()];
      var end = last && last.isPodLastBreak && last.isPodLastBreak() ? last.getLinearEnd() : null;
      if (!adTry.tried && end && edge && edge.end - end > 15000) {
        adTry.tried = 1;
        noteSkip(seg);
        psm.seekTo({ seekTarget: end + 500, exemptFromBreak: true, seekSource: 'ad_skip' });
        return;
      }
      if (cfg.liveMute && now - adTry.at > (adTry.tried ? 3000 : 0)) holdAd(v, false); else releaseAd();
      return;
    }
    if (seg.className !== 'PassiveBreakSegment') return;
    if (!adTry.tried && now - adTry.at >= 1000) { adTry.tried = 1; skipPod(seg); }   // e.g. switched to Auto during an ad
    else if (adTry.tried && now - adTry.at > 4000) holdAd(v, true);
  }

  // Speed: the app's decoder writes playbackRate on every load [@545036], so it is re-applied on ratechange.
  var seen = new WeakSet(), touched = new WeakSet(), budget = { t: 0, n: 0 };
  function applySpeed(v) {
    if (!v) return;
    var want = hold && hold.v === v && hold.fast ? 2 : isLive() ? 1 : cfg.speed;
    if (want === 1 && !touched.has(v)) return;          // never set: leave ordinary playback alone
    if (Math.abs(v.playbackRate - want) < 0.001) return;
    var now = Date.now();
    if (now - budget.t > 5000) { budget.t = now; budget.n = 0; }
    if (++budget.n > 12) return;                        // something else insists on another rate: do not fight it
    touched.add(v);
    try { v.playbackRate = want; } catch (e) { modErr('speed', e); }
  }
  var video = null;
  function findVideo() {
    var best = null, area = 0, all = document.getElementsByTagName('video');
    for (var i = 0; i < all.length; i++) {
      var r = all[i].getBoundingClientRect(), a = r.width * r.height;
      if (a > area) { area = a; best = all[i]; }
    }
    return area > innerWidth * innerHeight * 0.3 ? best : null;   // ignore small preview tiles
  }
  function attach(v) {
    if (seen.has(v)) return;
    seen.add(v);
    ['ratechange', 'playing', 'loadeddata'].forEach(function (n) { v.addEventListener(n, guard(n, function () { if (v === video) applySpeed(v); })); });
    v.addEventListener('error', guard('media error', function () { if (v.error) info.mediaError = clean('MediaError ' + v.error.code + ' ' + (v.error.message || '')); }));
  }
  onCfg('speed', function (s) { applySpeed(video); toast(isLive() ? 'Speed is fixed at 1x on live TV' : 'Speed ' + s + 'x'); });

  // ---------------------------------------------------------------------- UI
  var GREEN = '#1ce783';
  function el(tag, css, text) {
    var n = document.createElement(tag);
    if (css) n.style.cssText = css;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  var FONT = 'font-family:Samsung One,SamsungOne,Roboto,Arial,sans-serif;';
  var ui = (function () {
    var root, menuBox, diagBox, toastBox, clockBox, statsBox, dimBox, toastTimer = 0;
    var stack = [], open = false, diagOpen = false, diagAuto = false;

    function mount() {
      if (!document.body) return false;
      if (!root) {
        root = el('div', 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;' + FONT);
        root.id = 'hulu-tv-mod';
        dimBox = el('div', 'display:none;position:fixed;left:0;top:0;width:100vw;height:100vh;background:#000;');
        clockBox = el('div', 'display:none;position:fixed;right:3vw;top:3vh;color:#fff;font-size:3.4vh;font-weight:600;text-shadow:0 0 .6vh #000,0 0 .6vh #000;');
        statsBox = el('div', 'display:none;position:fixed;left:2vw;top:3vh;padding:1.4vh 1.4vw;background:rgba(0,0,0,.72);color:#fff;font-size:2.2vh;line-height:1.5;white-space:pre;border-radius:.8vh;');
        toastBox = el('div', 'display:none;position:fixed;left:50vw;bottom:9vh;transform:translateX(-50%);padding:1.8vh 2.4vw;background:rgba(11,12,15,.94);color:#fff;font-size:3vh;font-weight:600;border-left:.6vh solid ' + GREEN + ';border-radius:.8vh;white-space:nowrap;');
        diagBox = el('div', 'display:none;position:fixed;left:0;top:0;width:100vw;height:100vh;box-sizing:border-box;padding:3vh 3vw;background:#07090c;color:#fff;font-size:2.55vh;line-height:1.32;overflow:hidden;');
        menuBox = el('div', 'display:none;position:fixed;left:0;top:0;width:100vw;height:100vh;box-sizing:border-box;padding:5vh 14vw;background:rgba(7,9,12,.95);color:#fff;');
        [dimBox, clockBox, statsBox, toastBox, diagBox, menuBox].forEach(function (n) { root.appendChild(n); });
      }
      if (root.parentNode !== document.body) document.body.appendChild(root);
      return true;
    }

    // ---- menu model
    var SKIP3 = [['auto', 'Skip automatically'], ['ask', 'Ask me'], ['off', 'Play']];
    var BTN3 = [['auto', 'Skip automatically'], ['ask', 'Show Hulu\'s button'], ['off', 'Hide button']];
    var ONOFF = [[true, 'On'], [false, 'Off']];
    function pick(label, key, opts, hint, need) { return { label: label, key: key, opts: opts, hint: hint, need: need }; }
    function speedRow() {
      return { label: 'Playback speed', hint: 'Left / Right to change, OK for normal speed', value: function () { return cfg.speed + 'x'; },
        move: function (dir) {
          var s = Math.round((cfg.speed + dir * cfg.speedStep) * 100) / 100;
          setCfg('speed', Math.min(2, Math.max(0.5, s)));
        },
        ok: function () { setCfg('speed', 1); } };
    }
    function mins(ms) { return ms >= 60000 ? Math.round(ms / 60000) + ' min' : Math.round(ms / 1000) + ' s'; }
    var PAGES = {
      root: { title: 'Hulu mod', rows: function () {
        return [
          speedRow(),
          { label: 'Ads', page: 'ads', value: function () { return hooks.ads === false ? 'Not available' : { auto: 'Skipping', ask: 'Ask', off: 'Playing' }[cfg.adMode]; } },
          { label: 'Intros, credits, prompts', page: 'skips' },
          { label: 'Speed and quality', page: 'play' },
          { label: 'Clock and screen', page: 'screen' },
          pick('Playback stats on screen', 'stats', ONOFF),
          { label: 'Diagnostics', hint: 'Channel Down or Blue also opens this', ok: function () { close(); showDiag(false); } }
        ];
      } },
      ads: { title: 'Ads', rows: function () {
        return [
          hooks.ads === false && { label: 'Ad skipping is off: Hulu changed its app', info: true, hint: 'Playback is left untouched. The module needs an update.' },
          pick('Ad breaks', 'adMode', SKIP3, '"Ask me" shows a prompt; press OK to skip', 'ads'),
          pick('Promos and bumpers', 'promoMode', SKIP3, 'Hulu promos and notices before or after a show', 'ads'),
          pick('Mute live TV ads', 'liveMute', ONOFF, 'Live ads cannot be skipped unless you are behind live. Needs Ad breaks on automatic.', 'ads'),
          pick('Hide ads on the pause screen', 'hidePauseAds', ONOFF, '', 'pauseAd'),
          { label: 'Skipped now / in total', info: true, value: function () { return count.ads + ' / ' + count.totalAds + ' ads (' + mins(count.totalMs || 0) + ')'; } }
        ];
      } },
      skips: { title: 'Intros, credits, prompts', rows: function () {
        return [
          pick('Intros', 'introMode', BTN3, 'Uses Hulu\'s own markers. An intro is auto-skipped once; rewinding shows the button.', 'skip'),
          pick('Recaps', 'recapMode', BTN3, '', 'skip'),
          pick('End credits', 'creditsMode', [['auto', 'Go to next episode'], ['off', 'Hulu default']], 'Same series only, and only with Autoplay on in Hulu', 'control'),
          pick('Answer "Still there?" for me', 'stillWatching', ONOFF, '', 'idle')
        ];
      } },
      play: { title: 'Speed and quality', rows: function () {
        return [
          speedRow(),
          pick('Speed step', 'speedStep', [[0.05, '0.05'], [0.1, '0.1'], [0.25, '0.25'], [0.5, '0.5']]),
          pick('Maximum bitrate', 'maxBitrate', [[0, 'No limit'], [10000000, '10 Mbps'], [6000000, '6 Mbps'], [3000000, '3 Mbps']], 'Lower this if video buffers. Applies from the next video.', 'settings')
        ];
      } },
      screen: { title: 'Clock and screen', rows: function () {
        return [
          pick('Clock', 'clock', ONOFF),
          cfg.clock && pick('Clock format', 'clock12', [[true, '12 hour'], [false, '24 hour']]),
          cfg.clock && pick('Hide clock while playing', 'clockHidePlaying', ONOFF),
          pick('Dim screen when paused', 'dim', ONOFF),
          cfg.dim && pick('Dim after', 'dimAfter', [[15, '15 s'], [30, '30 s'], [60, '1 min'], [180, '3 min'], [300, '5 min']]),
          cfg.dim && pick('Dim amount', 'dimLevel', [[0.5, '50%'], [0.7, '70%'], [0.9, '90%']]),
          pick('Messages when something is skipped', 'toasts', ONOFF),
          { label: 'Reset all settings', ok: function () { Object.keys(DEFAULTS).forEach(function (k) { if (cfg[k] !== DEFAULTS[k]) setCfg(k, DEFAULTS[k]); }); } }
        ];
      } }
    };
    function rows(page) { return PAGES[page].rows().filter(function (r) { return r && (!r.need || hooks[r.need] !== false); }); }
    function valueOf(r) {
      if (r.value) return r.value();
      if (!r.opts) return '';
      for (var i = 0; i < r.opts.length; i++) if (r.opts[i][0] === cfg[r.key]) return r.opts[i][1];
      return String(cfg[r.key]);
    }
    function render() {
      if (!open || !mount()) return;
      var top = stack[stack.length - 1], list = rows(top.page), i;
      top.sel = Math.min(top.sel, list.length - 1);
      while (menuBox.firstChild) menuBox.removeChild(menuBox.firstChild);
      menuBox.appendChild(el('div', 'font-size:5vh;font-weight:700;margin-bottom:3vh;', PAGES[top.page].title));
      for (i = 0; i < list.length; i++) {
        var on = i === top.sel, r = list[i];
        var row = el('div', 'display:flex;justify-content:space-between;align-items:center;height:7.6vh;padding:0 2vw;margin-bottom:.8vh;border-radius:.9vh;font-size:3.3vh;font-weight:600;' +
          (on ? 'background:' + GREEN + ';color:#04130b;' : 'background:rgba(255,255,255,.06);color:' + (r.info ? '#a9b0ba' : '#fff') + ';'));
        if (on) row.setAttribute('data-sel', '1');
        row.appendChild(el('span', '', r.label));
        var val = valueOf(r);
        row.appendChild(el('span', 'opacity:.85;', r.page ? (val ? val + '  \u203a' : '\u203a') : (on && (r.opts || r.move) ? '\u2039  ' + val + '  \u203a' : val)));
        menuBox.appendChild(row);
      }
      menuBox.appendChild(el('div', 'position:absolute;left:14vw;right:14vw;bottom:9vh;font-size:2.7vh;color:#d5dae1;', list[top.sel].hint || ''));
      menuBox.appendChild(el('div', 'position:absolute;left:14vw;right:14vw;bottom:4.5vh;font-size:2.3vh;color:#8d96a3;', 'Up / Down: move   |   Left / Right: change   |   OK: select   |   Back: ' + (stack.length > 1 ? 'previous page' : 'close')));
      menuBox.style.display = 'block';
    }
    function change(r, dir) {
      if (r.move) r.move(dir);
      else if (r.opts) {
        var at = 0;
        r.opts.forEach(function (o, n) { if (o[0] === cfg[r.key]) at = n; });
        setCfg(r.key, r.opts[(at + dir + r.opts.length) % r.opts.length][0]);
      }
    }
    function show() { hideDiag(); open = true; stack = [{ page: 'root', sel: 0 }]; if (!mount()) { open = false; return; } render(); }
    function close() { open = false; if (menuBox) menuBox.style.display = 'none'; }
    function key(code) {
      var top = stack[stack.length - 1], list = rows(top.page), r = list[top.sel];
      if (code === 38) top.sel = (top.sel + list.length - 1) % list.length;
      else if (code === 40) top.sel = (top.sel + 1) % list.length;
      else if (code === 37) change(r, -1);
      else if (code === 39) { if (r.page) stack.push({ page: r.page, sel: 0 }); else change(r, 1); }
      else if (code === 13) { if (r.page) stack.push({ page: r.page, sel: 0 }); else if (r.ok) r.ok(); else change(r, 1); }
      else if (code === 10009 || code === 27) { if (stack.length > 1) stack.pop(); else { close(); return; } }
      render();
    }

    // ---- diagnostics
    function line(name, text, bad) {
      var l = el('div', 'display:flex;margin-bottom:.55vh;');
      l.appendChild(el('span', 'flex:0 0 17vw;color:#8d96a3;', name));
      l.appendChild(el('span', 'flex:1;font-weight:600;overflow-wrap:anywhere;color:' + (bad ? '#ff8f7a' : '#fff') + ';', text));
      diagBox.appendChild(l);
    }
    function drawDiag() {
      if (!diagOpen || !mount()) return;
      while (diagBox.firstChild) diagBox.removeChild(diagBox.firstChild);
      var b = boot.report(), v = video, seg = curSeg();
      diagBox.appendChild(el('div', 'font-size:3.8vh;font-weight:700;margin-bottom:1.4vh;color:' + (b.ok ? GREEN : '#ff8f7a') + ';', 'Hulu mod ' + VERSION + ' - ' + b.text));
      var yes = [], no = [], wait = [];
      Object.keys(LABEL).forEach(function (k) { (hooks[k] === true ? yes : hooks[k] === false ? no : wait).push(LABEL[k]); });
      line('Hooks found', yes.join(', ') || (wait.length ? 'waiting for Hulu app' : 'none'), !yes.length);
      line('Hooks missing', no.join(', ') || 'none', no.length > 0);
      var s = Object.keys(shims).map(function (k) { return (/\.js$/.test(k) ? k : k.split('.').pop()) + ' (' + shims[k] + ')'; });
      line('Shims used', s.join(', ') || 'none');
      line('Widevine', drm.widevine, !/^supported/.test(drm.widevine));
      line('PlayReady', drm.playready, !/^supported/.test(drm.playready));
      line('Video', v ? videoText(v) : 'no video on screen');
      line('Player state', seg ? (seg.className || '?') + (inAd(seg) ? ' - AD' : '') + (isLive() ? ' - live' : '') : 'idle');
      line('Media error', info.mediaError || 'none', !!info.mediaError);
      line('Playback error', info.playError || 'none', !!info.playError);
      line('JS error', info.jsError || 'none', !!info.jsError);
      line('Load error', info.loadError || info.bootError || 'none', !!(info.loadError || info.bootError));
      line('Mod error', info.modError || 'none', !!info.modError);
      line('Ads skipped', count.ads + ' this session, ' + count.totalAds + ' in total');
      line('Settings', 'ads ' + cfg.adMode + ', promos ' + cfg.promoMode + ', intro ' + cfg.introMode + ', recap ' + cfg.recapMode + ', speed ' + cfg.speed + 'x, max ' + (cfg.maxBitrate ? cfg.maxBitrate / 1e6 + ' Mbps' : 'none'));
      line('Browser', clean((/(Tizen [\d.]+)/.exec(navigator.userAgent) || ['', 'not Tizen'])[1] + ', Chrome ' + ((/Chrome\/(\d+)/.exec(navigator.userAgent) || /(\d+)\.\d+\.\d+\.\d+/.exec(navigator.userAgent) || ['', '?'])[1]) + ', ' + innerWidth + 'x' + innerHeight + ', ' + location.hostname));
      diagBox.appendChild(el('div', 'position:absolute;left:3vw;bottom:2.4vh;font-size:2.2vh;color:#8d96a3;', 'Channel Down / Blue / Back: close   |   Channel Up / Green: menu'));
      diagBox.style.display = 'block';
    }
    function showDiag(auto) { close(); diagOpen = true; diagAuto = !!auto; drawDiag(); if (!mount()) diagOpen = false; }
    function hideDiag() { diagOpen = false; diagAuto = false; if (diagBox) diagBox.style.display = 'none'; }

    function doToast(text, ms, force) {
      if ((!cfg.toasts && !force) || !mount()) return;
      clearTimeout(toastTimer);
      toastBox.textContent = text; toastBox.style.display = 'block';
      toastTimer = setTimeout(clearToast, ms || 2600);
    }
    function clearToast() { clearTimeout(toastTimer); if (toastBox) toastBox.style.display = 'none'; }

    function setDisplay(n, on) { var d2 = on ? 'block' : 'none'; if (n && n.style.display !== d2) n.style.display = d2; }
    function overlays(playing, dimmed) {
      if (!mount()) return;
      setDisplay(clockBox, cfg.clock && !(cfg.clockHidePlaying && playing));
      if (cfg.clock) {
        var n = new Date(), h = n.getHours(), m = ('0' + n.getMinutes()).slice(-2);
        var t = cfg.clock12 ? (h % 12 || 12) + ':' + m + (h < 12 ? ' AM' : ' PM') : ('0' + h).slice(-2) + ':' + m;
        if (clockBox.textContent !== t) clockBox.textContent = t;
      }
      setDisplay(statsBox, cfg.stats && !!video);
      if (cfg.stats && video) statsBox.textContent = videoText(video).replace(/, /g, '\n');
      dimBox.style.opacity = cfg.dimLevel;
      setDisplay(dimBox, dimmed);
    }
    return { isOpen: function () { return open; }, show: show, close: close, key: key, render: render,
      diagIsOpen: function () { return diagOpen; }, diagIsAuto: function () { return diagAuto; }, showDiag: showDiag, hideDiag: hideDiag, drawDiag: drawDiag,
      toast: doToast, clearToast: clearToast, overlays: overlays };
  })();
  function toast(t, ms, force) { guard('toast', ui.toast)(t, ms, force); }

  function videoText(v) {
    var ahead = 0, q = null, out = [];
    try { for (var i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime && v.currentTime <= v.buffered.end(i)) ahead = v.buffered.end(i) - v.currentTime; } catch (e) { /* detached */ }
    try { q = v.getVideoPlaybackQuality(); } catch (e) { /* unsupported */ }
    out.push(!v.videoWidth ? 'nothing loaded' : v.paused ? 'paused' : v.readyState < 3 ? 'buffering' : 'playing');
    out.push(v.videoWidth + 'x' + v.videoHeight, v.playbackRate + 'x' + (v.muted ? ' muted' : ''));
    out.push(Math.floor(v.currentTime) + ' s' + (v.duration > 0 ? ' of ' + (isFinite(v.duration) ? Math.floor(v.duration) + ' s' : 'live') : ''));
    out.push('buffer ' + ahead.toFixed(1) + ' s');
    if (q) out.push('dropped ' + q.droppedVideoFrames + '/' + q.totalVideoFrames);
    try { var kb = psm && psm.getContextValue('currentBitrate'); if (kb) out.push('start bitrate ' + kb); } catch (e) { /* none */ }
    return out.join(', ');
  }

  // -------------------------------------------------------- DRM probe (support query only)
  var drm = { widevine: 'checking', playready: 'checking' };
  function probe(name, systems) {
    if (!navigator.requestMediaKeySystemAccess) { drm[name] = 'no EME in this browser'; return; }
    var conf = [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.4d401f"' }], audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }];
    (function next(i, why) {
      if (i >= systems.length) { drm[name] = 'NOT supported (' + why + ')'; return; }
      navigator.requestMediaKeySystemAccess(systems[i], conf).then(function () { drm[name] = 'supported (' + systems[i] + ')'; }, function (e) { next(i + 1, e && e.name || 'rejected'); });
    })(0, '');
  }
  setTimeout(guard('drm', function () {
    probe('widevine', ['com.widevine.alpha']);
    probe('playready', ['com.microsoft.playready.recommendation', 'com.microsoft.playready']);
  }), 1500);

  // -------------------------------------------------------------------- boot
  var boot = (function () {
    var done = false, warned = false, kicked = false, watching = false, RELOAD = 'huluTvMod.reloaded';
    function loaded() { var b = window.hboot && window.hboot.bootstrap; return !!(b && b._manifest && b._scriptsLoaded >= b._manifest.scripts.length); }
    function reason() {
      if (info.bootError) return 'Hulu failed to start: ' + info.bootError;
      if (!window.hboot) return 'Hulu page did not load (network, or Hulu moved the app)';
      if (!window.hboot.bootstrap._manifest) return 'Hulu never started: TV network info did not arrive';
      if (!loaded()) return 'Hulu app file is still downloading';
      if (document.getElementById('boot-page')) return 'Hulu is stuck on its splash screen';
      return 'Hulu shows nothing';
    }
    function watchErrors() {
      var b = window.hboot && window.hboot.bootstrap, orig = b && b.handleBootError;
      if (watching || typeof orig !== 'function') return;
      watching = true;
      b.handleBootError = function (e) { info.bootError = clean(e && e.name || 'boot error'); return orig.apply(this, arguments); };
    }
    function check() {
      if (done) return;
      var age = Date.now() - T0;
      watchErrors();
      if (loaded() && !bundleSeen) {                    // injected too late to hook: one reload, the mod is cached by then
        var again = false;
        try { again = !sessionStorage.getItem(RELOAD); sessionStorage.setItem(RELOAD, '1'); } catch (e) { again = false; }
        if (again) { done = true; location.reload(); return; }
        bundleSeen = true; bundleDone();
      }
      if (!kicked && age > 6000 && window.hboot && !window.hboot.bootstrap._manifest && typeof window.onPageLoaded === 'function') {
        kicked = true; shims.onPageLoaded = 'started by mod';
        window.tizenConnectionInfo = window.tizenConnectionInfo || { ethernet: null, wifi: null };
        window.onPageLoaded();
      }
      if (loaded() && !info.bootError && !document.getElementById('boot-page') && document.body && document.body.innerText.trim()) {
        done = true;
        try { sessionStorage.removeItem(RELOAD); } catch (e) { /* private */ }
        if (ui.diagIsAuto()) ui.hideDiag();
        toast('Hulu mod ' + VERSION + (hooks.ads ? ' on' : ' on, but ad skipping is unavailable') + ' - Channel Up for menu', 6000);
        return;
      }
      if (!warned && (age > 20000 || info.bootError)) { warned = true; ui.showDiag(true); }
    }
    return { check: check, report: function () { return done ? { ok: true, text: 'Hulu started' } : { ok: false, text: warned ? reason() : 'Hulu is starting' }; } };
  })();

  // -------------------------------------------------------------------- keys
  var swallow = {}, lastKey = Date.now();
  function onKeyDown(ev) {
    var c = ev.keyCode, used = false;
    lastKey = Date.now();
    if (c === KEYS.ChannelUp || c === KEYS.ColorF1Green) { used = true; if (!ev.repeat) { if (ui.isOpen()) ui.close(); else ui.show(); } }
    else if (c === KEYS.ChannelDown || c === KEYS.ColorF3Blue) { used = true; if (!ev.repeat) { if (ui.diagIsOpen()) ui.hideDiag(); else ui.showDiag(false); } }
    else if (ui.isOpen() && (c === 13 || c === 10009 || c === 27 || (c >= 37 && c <= 40))) { used = true; if (!ev.repeat || (c >= 37 && c <= 40)) ui.key(c); }
    else if (ui.diagIsOpen() && (c === 10009 || c === 27)) { used = true; ui.hideDiag(); }
    else if (c === 13 && !ev.repeat && askActive()) { used = true; askAccept(); }
    else if (swallow[c] && ev.repeat) used = true;      // still holding the key that closed our panel
    if (used) { swallow[c] = true; stop(ev); } else delete swallow[c];
  }
  function onKeyEnd(ev) {                               // Hulu acts on key-up too, so the matching release is ours as well
    if (!swallow[ev.keyCode]) return;
    stop(ev);
    if (ev.type === 'keyup') delete swallow[ev.keyCode];
  }
  function stop(ev) { ev.preventDefault(); ev.stopImmediatePropagation(); }
  window.addEventListener('keydown', guard('keydown', onKeyDown), true);
  window.addEventListener('keypress', guard('keypress', onKeyEnd), true);
  window.addEventListener('keyup', guard('keyup', onKeyEnd), true);

  // -------------------------------------------------------------------- tick
  var pausedAt = 0;
  setInterval(guard('tick', function () {
    boot.check();
    video = findVideo();
    if (video) { attach(video); applySpeed(video); }
    followAds(video);
    var paused = !!video && video.paused && video.readyState > 1 && !video.ended;
    if (!paused) pausedAt = 0; else if (!pausedAt) pausedAt = Date.now();
    var dimmed = cfg.dim && paused && !ui.isOpen() && !ui.diagIsOpen() && Date.now() - Math.max(pausedAt, lastKey) > cfg.dimAfter * 1000;
    ui.overlays(!!video && !video.paused, dimmed);
    ui.drawDiag();
  }), 500);

  mod.state = function () {     // for tests and remote debugging; no personal data
    return { hooks: hooks, shims: shims, cfg: cfg, info: info, drm: drm, boot: boot.report(), ads: count.ads, menu: ui.isOpen(), diag: ui.diagIsOpen(), hold: !!hold };
  };
})();
