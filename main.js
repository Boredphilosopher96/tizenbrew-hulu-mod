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

  var VERSION = '1.0.3';
  var isTop = false;
  try { isTop = window.top === window.self; } catch (e) { isTop = false; }
  if (!isTop) return;                                   // TizenBrew injects into every frame
  if (!/(^|\.)hulu\.com$/.test(location.hostname) && !window.__HULU_MOD_TEST__) return;
  if (window.__huluTvMod) return;                       // ...and possibly more than once
  var mod = window.__huluTvMod = { version: VERSION };
  var T0 = Date.now();

  // ------------------------------------------------------------------ helpers
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function clean(s, max) {                              // short; never any paths, query strings, tokens or ids
    s = String(s === undefined || s === null ? '' : s).replace(/(https?:\/\/[^\/\s"')]+)[^\s"')]*/g, '$1').replace(/[?#][^\s"')]*/g, '')
      .replace(/[^\s"'<>(),;:=]+@[^\s"'<>(),;]+/g, '<email>').replace(/\b(Bearer|Basic)\s+[^\s"',;]+/gi, '$1 <hidden>').replace(/\beyJ[\w.-]{10,}/g, '<hidden>')
      .replace(/([\w-]*(?:token|auth|secret|passw|cookie|session|email|user_?id|profile_?id|api_?key)[\w-]*["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"',;&})]+)/gi, '$1<hidden>')
      .replace(/[0-9a-f]{8}-[0-9a-f-]{20,}|[0-9a-f]{16,}/gi, '#').replace(/\s+/g, ' ');
    max = max || 170;
    return s.length > max ? s.slice(0, max - 3) + '...' : s;
  }
  var info = { jsError: '', mediaError: '', playError: '', modError: '', bootError: '', loadError: '' };
  function modErr(where, e) { info.modError = clean(where + ': ' + (e && e.message || e)); }
  function guard(where, fn) {
    return function () { try { return fn.apply(this, arguments); } catch (e) { modErr(where, e); } };
  }
  window.addEventListener('error', guard('onerror', function (ev) {
    if (ev && ev.target && ev.target !== window && ev.target.tagName) {
      // webapis.js is a TV system file; Hulu copes without it once the shims are in
      if (ev.target.tagName === 'VIDEO') onVideoError(ev.target);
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
    skipMethod: 'jump', fastRate: 4,                                       // how an ad is passed: see 'passing an ad' below
    audio: 'auto', video: 'auto', plain: false,
    clock: false, clock12: true, clockHidePlaying: false,
    dim: true, dimAfter: 60, dimLevel: 0.7, toasts: true, stats: false
  };
  // The only values a saved setting may have; anything else falls back to the default.
  var SKIP = ['auto', 'ask', 'off'], VALID = {
    adMode: SKIP, promoMode: SKIP, introMode: SKIP, recapMode: SKIP, creditsMode: ['auto', 'off'],
    speedStep: [0.05, 0.1, 0.25, 0.5], maxBitrate: [0, 10000000, 6000000, 3000000], skipMethod: ['jump', 'fast'], fastRate: [2, 4, 8, 16],
    audio: ['auto', 'aac'], video: ['auto', 'safe'], dimAfter: [15, 30, 60, 180, 300], dimLevel: [0.5, 0.7, 0.9]
  };
  var FORMAT = 2, cfg = Object.assign({}, DEFAULTS), listeners = {};
  try {
    var saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    // 1.0.1 and test builds saved workarounds for a sound fault that was TizenBrew's, not Hulu's: start those afresh once.
    if (saved && saved.format !== FORMAT) ['skipMethod', 'fastRate', 'audio', 'video', 'plain'].forEach(function (k) { delete saved[k]; });
    Object.keys(DEFAULTS).forEach(function (k) { if (saved && typeof saved[k] === typeof DEFAULTS[k] && (!VALID[k] || VALID[k].indexOf(saved[k]) >= 0)) cfg[k] = saved[k]; });
  } catch (e) { modErr('settings', e); }
  cfg.speed = Math.min(2, Math.max(0.5, cfg.speed)) || 1;
  function setCfg(k, v) {
    cfg[k] = v;
    try { localStorage.setItem(KEY, JSON.stringify(Object.assign({ format: FORMAT }, cfg))); } catch (e) { modErr('save', e); }
    (listeners[k] || []).forEach(function (f) { guard('cfg ' + k, f)(v); });
  }
  function onCfg(k, f) { (listeners[k] = listeners[k] || []).push(f); }

  var count = { ads: 0, ms: 0, totalAds: 0, totalMs: 0 };
  try { var old = JSON.parse(localStorage.getItem(TOTAL) || '{}') || {}; count.totalAds = Number(old.totalAds) || 0; count.totalMs = Number(old.totalMs) || 0; } catch (e) { /* fresh */ }
  function countAds(n, ms) {
    ms = Number(ms) || 0;
    count.ads += n; count.ms += ms; count.totalAds = (count.totalAds || 0) + n; count.totalMs = (count.totalMs || 0) + ms;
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
  var hooks = {}, LABEL = { ads: 'ad breaks', adChoice: 'ad choice', psm: 'player state', control: 'playback control', skip: 'intro/recap', idle: 'still watching', pauseAd: 'pause ads', settings: 'app settings', caps: 'format choice', seek: 'seek log' };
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
  // One skip = one 'pass'. It is only counted and announced once the show is really playing again: see tickPass.
  var pass = null;
  function noteSkip(seg, to) {
    var s = rawSeg(seg), name = seg.stateName || s, now = Date.now();
    var from = s.linear_start, end = s.linear_end;        // what getLinearStart / End return; choose-your-ad cards lack those methods
    if (!pass) pass = { at: now, seen: now, from: from, end: end, to: to || null, back: null, names: [], count: 0, ms: 0, tries: 0, first: !playerActive(), left: playhead(), moved: false };
    if (pass.names.indexOf(name) >= 0) return;
    pass.names.push(name); pass.ms += Number(s.duration) || 0;
    if (Number(s.duration) > 0 || seg.className === 'InteractiveBreakSegment') pass.count++;         // Hulu also has empty ad markers: nothing was skipped there
    if (from < pass.from) pass.from = from;
    if (end > pass.end) pass.end = end;
  }
  trap('onEnterBreak', {
    hook: 'ads',
    after: function (p) {
      if (p.className !== 'PassiveBreakSegment' || !fnsOn(p, ['skipAdAndJumpToNextSegment', 'markViewed', 'startBreakGracePeriod', 'isPodLastBreak', 'transitionToNextSegment'])) return false;
      PassiveProto = p;
      var orig = p.onEnterBreak;
      p.onEnterBreak = function (e) {
        var skip = false;
        if (cfg.plain) return orig.apply(this, arguments);
        try {
          var mode = modeOf(this);
          // Our own skip of a promo must not carry over to ads the viewer wants to see (Hulu passes the flag down the break).
          if (pass && e && e.shouldSkipPod && mode !== 'auto' && (askedPod === null || askedPod !== rawSeg(this).pod_id)) e = Object.assign({}, e, { shouldSkipPod: false });
          skip = !!(e && e.shouldSkipPod) || mode === 'auto' && cfg.skipMethod !== 'fast' && !atEdge(this);
          if (skip) {
            e = Object.assign({}, e, { shouldSkipPod: true });
            noteSkip(this); noteJump();
            if (e.returnSegmentPosition !== undefined && e.returnSegmentPosition !== null) pass.back = e.returnSegmentPosition;
          } else if (mode === 'ask') askSkip(this);
          else if (mode === 'auto' && cfg.skipMethod !== 'fast') { if (this.getLinearEnd() > 0) holdAd(video, 'pass', this.getLinearEnd()); }     // followAds jumps once the ad's player is up
        } catch (err) { modErr('ad enter', err); }
        return orig.call(this, e);
      };
      // BaseBreakSegment.isEnabled [@2053010]: "must a seek stop at this pod?" - not if we would skip it anyway.
      var base = Object.getPrototypeOf(p);
      if (base && base.className === 'BaseBreakSegment' && has(base, 'isEnabled')) {
        var en = base.isEnabled;
        base.isEnabled = function () { return !cfg.plain && modeOf(this) === 'auto' ? false : en.apply(this, arguments); };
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
        if (cfg.plain || !PassiveProto || modeOf(this) !== 'auto' || cfg.skipMethod === 'fast') return orig.apply(this, arguments);
        this.returnSegmentName = e && e.returnSegmentName;
        this.returnSegmentPosition = e && e.returnSegmentPosition;
        this.startBreakGracePeriod();
        noteSkip(this); noteJump();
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
          var why = clean(ev && ev.message, 600);
          if (why) info.mediaError = why;
          onPlayerError(type, why, x);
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
        if (type === 'PLAYBACK_FAILED') guard('failed', onFailed)(d);
        if (type === 'PLAYBACK_COMPLETED' && pass) guard('completed', passDone)(pass);
        var r = orig.apply(this, arguments);
        if (type === 'PLAYBACK_END_CREDITS_HIT' && cfg.creditsMode === 'auto' && !cfg.plain && run.secs >= 3 && creditsDone !== run.id) setTimeout(guard('credits', skipCredits), 0);
        return r;
      };
      return true;
    }
  });
  // Only when the show has played into its credits by itself (not after scrubbing or resuming there), once per title.
  var run = { id: null, at: null, secs: 0 }, creditsDone = null;
  function trackRun() {         // seconds of uninterrupted show, on Hulu's content clock, which does not include ads
    var id = psm && psm.getContextValue('contentId') || null, at = psm && psm.getContextValue('watchedProgress');
    if (id !== run.id) run = { id: id, at: null, secs: 0 };
    if (typeof at !== 'number') return;
    var d = run.at === null ? 0 : (at - run.at) / 1000;
    if (d < 0 || d > 3.5) run.secs = 0; else run.secs += d;
    run.at = at;
  }
  function skipCredits() {      // only to the next episode of the same series, and only if autoplay is on in the profile
    if (!pc || pc.isLive() || !pc.getEntityController().isAutoplaySameSeries()) return;
    var ent = pc.getEntityController(); ent = ent.getCurrentEntity ? ent.getCurrentEntity() : ent.currentEntity;
    if (ent && typeof ent.isAutoSkipCreditsCancelled === 'function' && ent.isAutoSkipCreditsCancelled()) return;   // viewer chose to watch them
    creditsDone = run.id;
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
        if (cfg.plain) return orig.apply(this, args);
        if (mode === 'off') return undefined;
        try { region = this.getPlaybackController().getEntityController().getCurrentSkippableRegion(); } catch (e) { modErr('region', e); }
        // Rewinding into an intro that was already skipped once shows Hulu's button instead of fighting the viewer.
        if (mode !== 'auto' || !region || regionsDone.has(region)) return orig.apply(this, args);
        regionsDone.add(region);
        setTimeout(function () {
          try { act(recap ? 'recap skipped' : 'intro skipped'); self.getPlaybackController().skipCurrentRegion(); toast(recap ? 'Skipped recap' : 'Skipped intro'); }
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
        if (cfg.plain || !cfg.stillWatching || typeof confirmed !== 'function') return orig.apply(this, arguments);
        setTimeout(function () { confirmed(); toast('Still watching: answered yes'); }, 0);
        return undefined;
      };
    }
  });
  // --- pause-screen ads: PauseAdContainer.checkAdRequirements [@4501834]
  trap('checkAdRequirements', {
    hook: 'pauseAd',
    wrap: function (orig) { return function () { return cfg.hidePauseAds && !cfg.plain ? false : orig.apply(this, arguments); }; }
  });
  // --- app settings store [@928917]; "hulu-george-max-bitrate" is read for each new video [@1784039]
  trap('getAllLevelsSettings', { hook: 'settings', exports: true, wrap: function (orig, ex) { settings = ex; } });
  // --- "restart app" after a decode error needs filesystem + alarm privileges [@1076387]; reload the page instead
  trap('restartWithDeeplink', {
    wrap: function (orig) { return function () { try { return orig.apply(this, arguments); } catch (e) { location.reload(); } }; }
  });
  // --- formats Hulu is asked for: overridePlaybackConfig(config, player) [@1776853], run for every playlist request.
  // Stock behaviour: EC-3 (Dolby Digital Plus) is listed whenever the browser claims to support it [@1778104], AAC always.
  // "Stereo AAC" (a manual choice for unusual sound set-ups) removes EC-3 from the list, exactly as Hulu does itself for video tiles [@1997800]. "Safe video" uses
  // Hulu's own settings for no HEVC, no HDR and at most 1080p. Both only ever ask for less; DRM fields are not touched.
  var declared = '';
  trap('overridePlaybackConfig', {
    hook: 'caps', exports: true,
    wrap: function (orig) {
      return function (c, player) {
        guard('safe video', applySafeVideo)();
        return Promise.resolve(orig.apply(this, arguments)).then(function (out) {
          guard('audio choice', function () {
            if (cfg.audio === 'aac' && !cfg.plain) {
              var left = out.audio.codecs.values.filter(function (x) { return x.type !== 'EC3'; });
              if (left.length) out.audio.codecs.values = left;
            }
            preferAac(engineOf(player));
            declared = out.video.codecs.values.map(function (x) { return x.type + ' ' + x.width + 'x' + x.height + '@' + x.framerate; }).join(', ') + ', ' + out.video.dynamic_range +
              '; audio ' + out.audio.codecs.values.map(function (x) { return x.type; }).join(' + ') + '; ' + out.drm.values.map(function (x) { return x.type + ' ' + x.security_level; }).join(', ');
          })();
          return out;
        });
      };
    }
  });
  // If a manifest offers both anyway, the player's own codec preference [@270145] picks AAC. It falls back by itself.
  function preferAac(p) {       // p = Hulu's DASH player; also run when it has read a manifest
    var pref = p && p._avTrackManager && p._avTrackManager.audioPreference;
    if (!pref) return;
    if (cfg.audio === 'aac' && !cfg.plain) pref.codec = 'aac'; else if (pref.codec === 'aac') pref.codec = undefined;
  }
  var SAFE = { 'hulu-george-disable-hevc': true, 'hulu-client-feature-hdr': false, max_allowed_video_width: 1920, max_allowed_video_height: 1080 }, safeOn = false;
  function applySafeVideo() {
    var want = cfg.video === 'safe' && !cfg.plain;
    if (!settings || want === safeOn) return;
    safeOn = want;
    Object.keys(SAFE).forEach(function (k) { if (safeOn) settings.setSetting(k, SAFE[k], 'LOCAL'); else settings.removeSetting(k, 'LOCAL'); });
  }
  function applyQuality() {
    if (!settings || !fnsOn(settings, ['setSetting', 'removeSetting'])) { hooks.settings = false; return; }
    if (cfg.maxBitrate > 0 && !cfg.plain) settings.setSetting('hulu-george-max-bitrate', cfg.maxBitrate, 'LOCAL');
    else settings.removeSetting('hulu-george-max-bitrate', 'LOCAL');
  }
  onCfg('maxBitrate', applyQuality);
  onCfg('plain', applyQuality);

  // ---------------------------------------------------- what was playing when it broke (read only)
  function secs(t) { return (Math.round(t * 10) / 10) + ' s'; }
  var acts = [], parts = [], playedAll = 0, lastT = null, drmNow = '', failure = null, offer = null, titleId = null;
  function act(text) { acts.push({ at: Date.now(), text: text }); if (acts.length > 5) acts.shift(); }
  function newTitle() { acts = []; parts = []; playedAll = 0; lastT = null; drmNow = ''; failure = null; offer = null; info.mediaError = ''; info.playError = ''; }
  function huluPlayer() { return engineOf(psm && psm.getPlayer && psm.getPlayer()); }
  function engineOf(p) {        // Hulu's DASH player: the object that owns the DRM manager and the current period
    var n = 0;
    while (p && !p._drmManager && n++ < 6) p = p._player;
    return p || null;
  }
  function sample() {
    var p = huluPlayer(), v = video, id = psm && psm.getContextValue('contentId');
    if (id && id !== titleId) { titleId = id; newTitle(); }
    if (!p) return;
    patchEngine(p);
    var asset = p._player && p._player.asset, cur = parts[parts.length - 1];
    if (asset) {
      if (failure && failure.done && failure.asset !== asset && v && !v.paused && v.readyState > 2) { newTitle(); cur = null; }   // started again
      var a = asset.getSelectedAudioAset(), vid = asset.getSelectedVideoAset(), rep = vid.getReps()[vid._selectedRepIndex];
      if (!cur || cur.asset !== asset) {
        cur = { asset: asset, played: 0 }; lastT = null;
        parts.push(cur); if (parts.length > 3) parts.shift();
      }
      cur.kind = unitName(p._period);
      cur.offers = asset.getAudioAsets().map(function (x) { return x.getCodecs(); }).filter(function (x, i, all) { return all.indexOf(x) === i; }).join(', ');
      cur.audio = a.getCodecs() + ' ' + (a.getChannelCount() || '?') + 'ch ' + (a.getSamplingRate() || '') + (a.getDefaultKID() ? ' encrypted' : ' clear');
      cur.video = vid.getCodecs() + (rep ? ' ' + rep.getWidth() + 'x' + rep.getHeight() + '@' + (rep.getFrameRate() || '?') : '') + (vid.getHdr() ? ' HDR' : '') + (vid.getDefaultKID() ? ' encrypted' : ' clear');
    }
    if (v && cur) {
      var t = v.currentTime, d2 = lastT === null ? 0 : t - lastT;
      if (d2 > 0 && d2 < 3 && !v.seeking) { cur.played += d2; playedAll += d2; }
      lastT = t;
    }
    var d3 = drmText(p._drmManager.getStateInfo());
    if (d3) drmNow = d3;
  }
  function drmText(i) {         // Hulu's own licence log [@222180], without key ids, session ids or times
    if (!i || !i.sequence) return '';
    var steps = String(i.sequence).split(';').map(function (x) { return x.replace(/^\d+:/, '').replace(/\[(?!m=)[^\]]*\]?/, ''); }).filter(function (x, n, all) { return x !== all[n - 1]; });
    var keys = {}, raw = {};
    Object.keys(i.keyMap || {}).forEach(function (k) { keys[i.keyMap[k]] = (keys[i.keyMap[k]] || 0) + 1; });
    (Array.isArray(i.sessions) ? i.sessions : []).forEach(function (x) { Object.keys(x.keyStatus || {}).forEach(function (k) { raw[x.keyStatus[k]] = 1; }); });
    return clean((i.keySystem && i.keySystem.select || '?') + '; steps ' + steps.join(' > ') + '; keys ' + (Object.keys(keys).map(function (k) { return keys[k] + ' ' + k; }).join(', ') || 'none') +
      (Object.keys(raw).length ? ' (' + Object.keys(raw).join(', ') + ')' : ''), 330);
  }
  function partText(x) { return x.kind + ': SOUND ' + x.audio + ' (offered: ' + x.offers + ') | PICTURE ' + x.video + ' | played ' + secs(x.played); }
  function snapshot(why) {      // taken once per failure, before Hulu tears its player down
    guard('sample', sample)();
    var now = Date.now(), n = parts.length;
    return {
      why: why, now: n ? partText(parts[n - 1]) : 'nothing had loaded', before: n > 1 ? partText(parts[n - 2]) : 'none', played: secs(playedAll), drm: drmNow || 'not started',
      acts: acts.map(function (x) { return x.text + ' (' + secs((now - x.at) / 1000) + ' earlier)'; }).reverse().join('; ')  || 'none'
    };
  }
  function onVideoError(v) {    // runs in the capture phase, so before Hulu's own handler
    if (!v.error) return;
    var why = 'MediaError ' + v.error.code + ': ' + clean(v.error.message || 'no message', 600);
    info.mediaError = why;
    if (!failure && (v === video || !video)) failure = snapshot(why);
  }
  function onPlayerError(type, why, x) {
    if (!/FATAL|RETRYABLE/.test(type) && !why) return;
    if (!failure) failure = snapshot(why);
    failure.code = type + (x && x.category ? ' ' + x.category + '/' + x.classification : '');
    failure.why2 = why;
  }
  function onFailed(d) {
    info.playError = clean([d && d.vx_code, d && d.title, d && (d.debugMessage || d.message)].filter(Boolean).join(' - '), 600);
    if (!failure) failure = snapshot(info.playError);
    var all = failure.why + ' ' + (failure.why2 || '') + ' ' + info.playError;
    var audio = /audio (error|decod)|audio=false/i.test(all), decode = /DECODE/i.test(all);
    offer = null;
    failure.done = true; failure.asset = parts.length ? parts[parts.length - 1].asset : null;
    if (lastPass && Date.now() - lastPass.at < 30000 && decode) {        // it broke right after we passed an ad: that comes first
      if (lastPass.how !== 'fast' && cfg.skipMethod !== 'fast' && !audio) offer = { key: 'skipMethod', value: 'fast', text: 'This broke right after jumping over an ad. Press OK to fast-forward through ads instead.', done: 'Ads will be fast-forwarded. Start the title again.' };
      else if (lastPass.how === 'fast' && cfg.fastRate > 2) offer = { key: 'fastRate', value: 2, text: 'This broke while fast-forwarding an ad. Press OK to use a lower speed.', done: 'Ads will be passed at 2x. Start the title again.' };
      else if (lastPass.how === 'fast') offer = { key: 'adMode', value: 'off', text: 'This broke while fast-forwarding an ad. Press OK to let ads play.', done: 'Ads will play. Start the title again.' };
    } else if (hooks.caps === true && decode && !audio && cfg.video !== 'safe') {
      offer = { key: 'video', value: 'safe', text: 'The TV could not decode this video. Press OK to use Safe video from now on.', done: 'Safe video is on. Start the title again.' };
    }
    // Stock TizenBrew cannot play protected sound in any app, whatever the format; no setting here changes that.
    var sealed = audio && decode && / encrypted/.test(failure.now.split('|')[0]);
    if (sealed) offer = null;
    failure.advice = offer ? offer.text : sealed ? 'The TV refused protected sound. The standard TizenBrew app cannot play it: install the TizenBrew build with protected playback.' : cfg.plain ? 'Failed in Plain mode, so ad skipping and the other features are not the cause.' : 'To rule this module out: menu, Compatibility, Plain mode on, then try again.';
    setTimeout(function () { ui.showDiag(false); }, 700);
  }
  function takeOffer() { var o = offer; offer = null; if (failure) failure.advice = o.done; setCfg(o.key, o.value); ui.hideDiag(); toast(o.done, 7000, true); }

  // ------------------------------------------------------- playback follow-up
  function curSeg() {
    try { return psm && psm.states && psm.states[psm.getCurrentState()] || null; } catch (e) { return null; }
  }
  function isLive() { try { return !!(psm && psm.isLive()); } catch (e) { return false; } }
  function inAd(seg) { try { return !!(seg && seg.isBreak() && seg.isPlaying()); } catch (e) { return false; } }

  // --- passing an ad
  // 'jump'  = Hulu's own skip (default). A break in the middle of a show is left BEFORE Hulu reaches it: Hulu gives every
  //           ad a new player, and a seek while that player is being built can hang for good. Seen on a Tizen 10 TV.
  // 'fast'  = no seek at all: mute, cover the picture, play the ad faster and let Hulu change over by itself
  var lastPass = null;
  function noteJump() { lastPass = { at: Date.now(), how: 'jump' }; }
  function playerActive() { try { return !!psm.getPlayer().isActive(); } catch (e) { return false; } }
  function playhead() { try { return psm.getPlayer().getPlayhead(); } catch (e) { return NaN; } }     // ms, Hulu's clock including ads
  function atEdge(seg) {        // Hulu's player is at this break already, so its ad player is being built right now
    if (leaving || !playerActive()) return false;                  // nothing loaded yet: an ad before the show is simply never loaded
    var ph = playhead();
    return ph >= seg.getLinearStart() - 400 && ph < seg.getLinearEnd();
  }
  var early = null, leaving = false, LEAD = 450;          // ms before the break
  function breakAhead(seg) {    // ms of show left before a break we skip, or NaN
    var v = video;
    if (hooks.ads !== true || cfg.plain || cfg.skipMethod === 'fast' || pass || !v || v.paused || v.seeking || v.readyState < 3 || isLive()) return NaN;
    if (!seg || seg.className !== 'ContentSegment') return NaN;
    var next = psm.states[seg.getNextSegmentName()];
    if (!next || !/^(Passive|Interactive)BreakSegment$/.test(next.className) || modeOf(next) !== 'auto') return NaN;
    return seg.getLinearEnd() - playhead();
  }
  function leaveEarly() {       // 10 times a second; the exact moment is then timed
    var seg = curSeg(), left = breakAhead(seg), rate = Math.max(1, video && video.playbackRate || 1);
    if (early || !(left > 310 && left < 1500 * rate)) return;
    early = seg;
    setTimeout(guard('leave early', function () {
      early = null;
      var now = curSeg(), l = breakAhead(now);
      if (now !== seg || !(l > 310 && l < LEAD * rate + 200)) return;               // paused, sought, or too late: then followAds jumps from inside the ad
      leaving = true;
      try { seg.transitionToNextSegment({ transitionType: 'PROGRESS_OCCURRED' }); } finally { leaving = false; }   // what Hulu does itself 0.3 s before the break [@2110260]
    }), Math.max(0, (left - LEAD * rate) / rate));
  }
  // Follow every jump until the show plays. If the picture is still in the ad, or nothing plays, ask Hulu's player once more.
  function passTarget(seg) {
    var base = seg.getLinearStart(), at = pass.back === null ? null : Number(pass.back) - Number(seg.getCoreStart());
    return at > 0 ? base + at : base;
  }
  function tickPass() {         // 10 times a second
    if (!pass) return;
    var p = pass, now = Date.now(), seg = curSeg(), v = video, cls = seg && seg.className || '', ph = playhead();
    var gap = now - p.seen; p.seen = now;
    if (cls === 'Complete') { passDone(p); return; }
    if (!seg && p.first && now - p.at < 20000 && !cfg.plain) return;                 // Hulu's player is only just being made
    if (p.moved || !seg || cfg.plain || /^(Ready|Reset|StopVideo|Failure|PlayerUnmounted|Initialize|.*LoadPlaylist)$/.test(cls) && now - p.at > 1000 || now - p.at > 90000) { endPass(p, cls || 'left the player'); return; }
    if (/Paused$/.test(cls)) { p.at += gap; return; }
    if (!(p.from >= 0 && p.end >= p.from) || p.to !== null && !(p.to >= 0)) { endPass(p, 'break times unreadable'); return; }      // never seek or mute on a guess (a choose-your-ad card has no length: end = from)
    if (p.to === null && seg.isPlaying && seg.isPlaying() && seg.getLinearStart && !(seg.isBreak() && p.names.indexOf(seg.stateName) >= 0)) p.to = passTarget(seg);
    if (p.to === null && inAd(seg) && now - p.at > 2000) p.to = p.end;              // Hulu did not leave the ad: treat it as a failed jump
    if (p.to === null || !v || !(ph >= 0)) return;
    if (p.gaveUp && now - p.at > p.end - p.from + 5000) { endPass(p, 'gave up'); return; }       // whatever happens, the mute ends
    var there = ph >= p.to - 500, away = !p.first && ph < p.left - 500, runs = v.readyState >= 3 && !v.seeking && !v.paused, age = now - p.at;
    if (away) { endPass(p, 'viewer moved back'); return; }
    if (there) {
      if (hold && hold.kind === 'pass') releaseAd();
      if (p.gaveUp) { pass = null; return; }
      if (runs) { if (p.mark === undefined || ph < p.mark) p.mark = ph; else if (ph > p.mark + 150) { passDone(p); return; } } else p.mark = undefined;
    } else if (ph >= p.from - 50 && runs && age > 700) holdAd(v, 'pass', p.to);      // ad still on screen: at least keep it quiet
    if (p.gaveUp) return;
    var stuck = !there && runs ? 3000 : !runs ? (p.first ? 20000 : 6000) : 0;
    if (!stuck || age < stuck) return;
    if (p.tries++) { p.gaveUp = true; act('jump failed'); ui.cover(null); if (runs) toast('This ad cannot be skipped. Muted instead.', 4000); else { endPass(p, 'player stuck'); toast('Hulu\'s player is stuck. Press Back and start the title again.', 10000, true); } return; }
    p.at = now; act('jump repeated');
    psm.getPlayer().seekTo(p.to);
  }
  function passDone(p) {
    if (!p.count) { endPass(p, 'empty break'); return; }
    pass = null;
    countAds(p.count, p.ms); p.took = Date.now() - p.at; lastDone = { ads: p.count, took: p.took, tries: p.tries };
    act('jumped over ' + p.count + ' ad' + (p.count > 1 ? 's' : ''));
    toast('Skipped ad break' + (p.ms > 0 ? ' (' + Math.round(p.ms / 1000) + ' s)' : ''));
  }
  function endPass(p, why) { pass = null; if (hold && hold.kind === 'pass') releaseAd(); lastDone = { ads: 0, why: why, tries: p.tries }; }
  var lastDone = null;
  function jumpPod(seg) {
    seg.onEnterBreak({ shouldSkipPod: true, returnSegmentName: seg.returnSegmentName, returnSegmentPosition: seg.returnSegmentPosition });
  }
  function lastOfPod(seg) {
    var last = seg, n = 0;
    while (last && !last.isPodLastBreak() && n++ < 60) last = psm.states[last.getNextSegmentName()];
    return last && last.isPodLastBreak && last.isPodLastBreak() ? last : null;
  }
  // --- seeks, for the diagnostics page only
  var seekLog = null, engineSeen = new WeakSet();
  function unitName(u) {        // period ids are ad-1-0, content-1, ...; live periods carry a type instead
    var t = u && u.detail && u.detail.segmentType && u.detail.segmentType.value;
    return !u ? '?' : /^ad\b/i.test(t || u.id || '') ? 'ad' : 'show';
  }
  function patchEngine(p) {     // p = Hulu's DASH player; every seek, theirs or ours, ends in its _seek(position) [@676753]
    var proto = p && Object.getPrototypeOf(p);
    while (proto && !has(proto, '_seek')) proto = Object.getPrototypeOf(proto);
    if (!proto || engineSeen.has(proto)) return;
    engineSeen.add(proto);
    if (typeof proto._seek !== 'function' || typeof proto._enterPeriod !== 'function') { hooks.seek = false; return; }
    var orig = proto._seek, prep = proto._prepareForPlay;
    if (typeof prep === 'function') proto._prepareForPlay = function () { guard('sound track', preferAac)(this); return prep.apply(this, arguments); };
    hooks.seek = true;
    proto._seek = function (pos) {
      var pl = this._player, m = pl && pl.playbackManager, ms = m && m._mediaSource, from = this._period;
      var out = orig.apply(this, arguments);
      guard('seek log', function () {
        if (pass && pass.to !== null && Math.abs(pos.getPositionInContent() * 1000 - pass.to) > 1500) pass.moved = true;      // not our seek: the viewer's
        var now = this._player, m2 = now && now.playbackManager;
        seekLog = { at: Date.now(), m: m2, path: !pl || !now ? 'no player yet' : now !== pl ? 'new player' : m2 && m2._mediaSource !== ms ? 'new buffers' : 'same buffers' };
        act((lastPass && Date.now() - lastPass.at < 1500 && lastPass.how === 'jump' ? 'module' : 'Hulu') + ' seek ' + unitName(from) + (from !== pos.unit ? ' > ' : ' = ') + unitName(pos.unit) + ' to ' + secs(pos.getPositionInContent()) + ', ' + seekLog.path);
      }).call(this);
      return out;
    };
  }
  trap('_loadTwo', { hook: 'seek', wrap: function (orig) {     // platform player, start of every load; not overridden by the TV's subclass
    return function () { guard('engine', function () { patchEngine(engineOf(this)); }).call(this); return orig.apply(this, arguments); };
  } });
  var ask = null, askedPod = null;                      // askedPod = the pod the viewer chose to skip
  function askSkip(seg) {
    if (askedPod !== null && askedPod === rawSeg(seg).pod_id) return;
    ask = { seg: seg, until: Date.now() + 12000 };
    ui.prompt('Ad break - press OK to skip');
  }
  function askActive() { return !!ask && Date.now() < ask.until && inAd(curSeg()); }
  function askEnd() { ask = null; ui.prompt(null); }
  function tickAsk() { if (ask && (Date.now() > ask.until || Date.now() > ask.until - 11000 && !inAd(curSeg()))) askEnd(); }   // never outlives the ad
  function askAccept() {        // followAds does the rest, once the ad's player is ready
    askedPod = rawSeg(curSeg()).pod_id; askEnd(); followAds(video);
  }

  var hold = null;              // while set, the picture's sound (and speed) is ours; always handed back by releaseAd
  function holdAd(v, kind, end) {     // 'fast' = play it faster, 'pass' = about to be jumped, 'live' = just quiet
    var fast = kind === 'fast';
    if (!v) return;
    if (hold && (hold.v !== v || hold.kind !== kind)) releaseAd();
    if (!hold) {
      hold = { v: v, muted: v.muted, kind: kind, fast: fast, at: Date.now(), cap: cfg.fastRate, mark: null };
      v.muted = true;
      if (kind === 'live') toast('Live ad muted');
      if (kind === 'pass') ui.cover(0);
    }
    hold.end = end || null; hold.seen = Date.now();
    applySpeed(v);
  }
  function releaseAd() {
    if (!hold) return;
    var h = hold; hold = null;
    if (!h.muted) h.v.muted = false;
    if (h.fast) { lastPass = { at: Date.now(), how: 'fast' }; act('fast-forward ended'); }
    applySpeed(h.v);
    ui.cover(null);
  }
  function adLeft() {           // seconds of ads left before the show, on Hulu's own clock
    try { return hold && hold.end ? (hold.end - psm.getPlayer().getPlayhead()) / 1000 : null; } catch (e) { return null; }
  }
  function fastRate() {         // build up, and be back at normal speed before Hulu changes over to the show
    var left = adLeft();
    if (left === null || !inAd(curSeg())) return 1;
    var top = Date.now() - hold.at < 1200 ? Math.min(2, hold.cap) : hold.cap;
    return left > top * 0.8 ? top : left > 1.6 ? Math.min(2, top) : 1;
  }
  function tickHold() {         // 10 times a second, only while holding
    if (hold && hold.kind === 'live' && !inAd(curSeg()) && Date.now() - hold.seen > 1500) releaseAd();
    if (!hold || !hold.fast) return;
    var seg = curSeg(), v = hold.v, now = Date.now(), left = adLeft();
    if (inAd(seg)) { hold.seen = now; lastPass = { at: now, how: 'fast' }; }
    if (v !== video || cfg.plain || seg && seg.isContentSegment && seg.isContentSegment() && seg.isPlaying() || now - hold.seen > 8000) { releaseAd(); return; }
    applySpeed(v);
    ui.cover(v.paused ? null : left > 0 ? Math.ceil(left) : 0);
    if (v.paused || v.readyState < 3 || v.playbackRate < 2 || !hold.mark || hold.mark.rate !== v.playbackRate) { hold.mark = { at: now, t: v.currentTime, rate: v.playbackRate }; return; }
    if (now - hold.mark.at > 2000) {                    // the TV does not really run this fast: go down a step
      if (v.currentTime - hold.mark.t < 2 * hold.mark.rate * 0.5 && hold.cap > 2) { hold.cap /= 2; act('fast-forward lowered to ' + hold.cap + 'x'); }
      hold.mark = null;
    }
  }
  setInterval(guard('hold', function () { leaveEarly(); tickPass(); tickHold(); tickAsk(); }), 100);

  var adTry = null, fastSeen = null, asked = null;
  function followAds(v) {
    if (hooks.ads !== true || cfg.plain) { releaseAd(); return; }                     // unknown app build: never touch playback
    var seg = curSeg();
    if (pass) return;                                   // tickPass is in charge
    if (!inAd(seg)) {
      if (seg && seg.isContentSegment && seg.isContentSegment()) { adTry = null; askedPod = null; if (hold && !hold.fast) releaseAd(); }
      if (hold && hold.kind === 'pass') releaseAd();    // the others: tickHold decides, there are short gaps between two ads
      return;
    }
    var chosen = askedPod !== null && askedPod === rawSeg(seg).pod_id;
    if (modeOf(seg) !== 'auto' && !chosen) {
      releaseAd();
      if (modeOf(seg) === 'ask' && (!ask || ask.seg !== seg) && asked !== seg) { asked = seg; askSkip(seg); }      // also when Ask is chosen during an ad
      return;
    }
    if (ask) askEnd();
    var now = Date.now(), live = seg.className === 'LiveBreakSegment';
    if (!live && seg.className !== 'PassiveBreakSegment') return;
    if (!adTry || adTry.seg !== seg) adTry = { seg: seg, at: now, tried: 0 };
    var last = lastOfPod(seg), end = last ? last.getLinearEnd() : null, edge = live && psm.getContextValue('liveWindow');
    // A live ad can only be passed when the viewer is far enough behind live for its end to exist already.
    var can = end > 0 && (!live || edge && edge.end - end > 15000);
    if (can && cfg.skipMethod === 'fast') {
      if (fastSeen !== seg) { fastSeen = seg; countAds(1, rawSeg(seg).duration); if (!hold) act('fast-forward started'); }
      holdAd(v, 'fast', end);
      return;
    }
    if (live) {
      if (!adTry.tried && can) {
        adTry.tried = 1;
        for (var x = seg, n = 0; x && n++ < 60; x = x === last ? null : psm.states[x.getNextSegmentName()]) noteSkip(x, end + 500);
        noteJump();
        psm.seekTo({ seekTarget: end + 500, exemptFromBreak: true, seekSource: 'ad_skip' });
        return;
      }
      if (cfg.liveMute) { holdAd(v, 'live'); hold.seen = now; } else releaseAd();
      return;
    }
    if (cfg.skipMethod === 'fast' || adTry.tried) return;                             // no known end, or tried already: let it play
    if (!(end > 0)) return;
    // Already inside the ad: wait until its player really runs, quietly, then jump.
    if (!v) return;
    holdAd(v, 'pass', end);
    var ph = playhead(), ready = v.readyState >= 3 && !v.seeking && !v.paused && ph > seg.getLinearStart() - 100 && ph < end;
    if (!ready) adTry.ready = 0; else if (!adTry.ready) adTry.ready = now;
    if (ready && now - adTry.ready >= 400 || !v.paused && now - adTry.at > 8000) { adTry.tried = 1; jumpPod(seg); }
  }

  // Speed: the app's decoder writes playbackRate on every load [@545036], so it is re-applied on ratechange.
  var seen = new WeakSet(), touched = new WeakSet(), budget = { t: 0, n: 0 };
  function applySpeed(v) {
    if (!v) return;
    var want = hold && hold.v === v && hold.fast ? fastRate() : isLive() || cfg.plain || hooks.psm === false ? 1 : cfg.speed;     // without the state hook live TV cannot be told apart
    if (want === 1 && !touched.has(v)) return;          // never set: leave ordinary playback alone
    if (Math.abs(v.playbackRate - want) < 0.001) return;
    var now = Date.now();
    if (now - budget.t > 5000) { budget.t = now; budget.n = 0; }
    if (++budget.n > (hold ? 30 : 12)) return;                        // something else insists on another rate: do not fight it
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
    v.addEventListener('error', guard('media error', function () { if (v.error) onVideoError(v); }));
  }
  onCfg('speed', function (s) { applySpeed(video); toast(isLive() ? 'Speed is fixed at 1x on live TV' : hooks.psm === false ? 'Speed is not available: Hulu changed its app' : 'Speed ' + s + 'x'); });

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
    var root, menuBox, diagBox, toastBox, clockBox, statsBox, dimBox, coverBox, coverText, promptBox, toastTimer = 0;
    var stack = [], open = false, diagOpen = false, diagAuto = false;

    function mount() {
      if (!document.body) return false;
      if (!root) {
        root = el('div', 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;' + FONT);
        root.id = 'hulu-tv-mod';
        dimBox = el('div', 'display:none;position:fixed;left:0;top:0;width:100vw;height:100vh;background:#000;');
        coverBox = el('div', 'display:none;position:fixed;left:0;top:0;width:100vw;height:100vh;background:#07090c;color:#fff;text-align:center;');
        coverBox.appendChild(el('div', 'margin-top:42vh;font-size:4.4vh;font-weight:700;', 'Skipping ads'));
        coverText = coverBox.appendChild(el('div', 'margin-top:1.5vh;font-size:3vh;color:' + GREEN + ';'));
        clockBox = el('div', 'display:none;position:fixed;right:3vw;top:3vh;color:#fff;font-size:3.4vh;font-weight:600;text-shadow:0 0 .6vh #000,0 0 .6vh #000;');
        statsBox = el('div', 'display:none;position:fixed;left:2vw;top:3vh;padding:1.4vh 1.4vw;background:rgba(0,0,0,.72);color:#fff;font-size:2.2vh;line-height:1.5;white-space:pre;border-radius:.8vh;');
        toastBox = el('div', 'display:none;position:fixed;left:50vw;bottom:9vh;transform:translateX(-50%);padding:1.8vh 2.4vw;background:rgba(11,12,15,.94);color:#fff;font-size:3vh;font-weight:600;border-left:.6vh solid ' + GREEN + ';border-radius:.8vh;white-space:nowrap;');
        diagBox = el('div', 'display:none;position:fixed;left:0;top:0;width:100vw;height:100vh;box-sizing:border-box;padding:3vh 3vw;background:#07090c;color:#fff;font-size:2.3vh;line-height:1.25;overflow:hidden;');
        menuBox = el('div', 'display:none;position:fixed;left:0;top:0;width:100vw;height:100vh;box-sizing:border-box;padding:5vh 14vw;background:rgba(7,9,12,.95);color:#fff;');
        promptBox = el('div', 'display:none;position:fixed;left:50vw;bottom:18vh;transform:translateX(-50%);padding:1.8vh 2.4vw;background:rgba(11,12,15,.94);color:#fff;font-size:3vh;font-weight:600;border-left:.6vh solid ' + GREEN + ';border-radius:.8vh;white-space:nowrap;');
        coverBox.style.zIndex = -1; promptBox.style.zIndex = -1;
        [dimBox, clockBox, statsBox, toastBox, diagBox, menuBox, coverBox, promptBox].forEach(function (n) { root.appendChild(n); });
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
      return { label: 'Playback speed', hint: 'Left / Right to change, OK for normal speed. Live TV always plays at 1x.', value: function () { return hooks.psm === false ? 'Not available' : cfg.speed + 'x'; },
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
          { label: 'Ads', page: 'ads', value: function () { return cfg.plain ? 'Off (Plain mode)' : hooks.ads === false ? 'Not available' : { auto: 'Skipping', ask: 'Ask', off: 'Playing' }[cfg.adMode]; } },
          { label: 'Intros, credits, prompts', page: 'skips' },
          { label: 'Speed and quality', page: 'play' },
          { label: 'Clock and screen', page: 'screen' },
          { label: 'Compatibility', page: 'compat', value: function () { return cfg.plain ? 'Plain mode' : [cfg.audio === 'aac' && 'Stereo sound', cfg.video === 'safe' && 'Safe video'].filter(Boolean).join(', '); } },
          pick('Playback stats on screen', 'stats', ONOFF),
          { label: 'Diagnostics', hint: 'Channel Down or Blue also opens this', ok: function () { close(); showDiag(false); } }
        ];
      } },
      ads: { title: 'Ads', rows: function () {
        return [
          hooks.ads === false && { label: 'Ad skipping is off: Hulu changed its app', info: true, hint: 'Playback is left untouched. The module needs an update.' },
          pick('Ad breaks', 'adMode', SKIP3, '"Ask me" shows a prompt; press OK to skip', 'ads'),
          pick('Skip method', 'skipMethod', [['jump', 'Jump'], ['fast', 'Fast-forward']], 'Jump is instant. Fast-forward is slower; try it if jumping causes trouble.', 'ads'),
          cfg.skipMethod === 'fast' && pick('Fast-forward speed', 'fastRate', [[2, '2x'], [4, '4x'], [8, '8x'], [16, '16x']], 'Silent, behind a cover. Lower it if ads get stuck.', 'ads'),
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
      compat: { title: 'Compatibility', rows: function () {
        return [
          hooks.caps === false && { label: 'Sound and video choice is not available', info: true, hint: 'Hulu changed its app. The module needs an update.' },
          hooks.caps !== false && { label: 'Sound', hint: 'Automatic is Hulu\'s own choice, with Dolby. Applies from the next title.',
            value: function () { return cfg.audio === 'aac' ? 'Stereo AAC' : 'Automatic'; }, move: function () { setCfg('audio', cfg.audio === 'aac' ? 'auto' : 'aac'); }, ok: function () { this.move(); } },
          pick('Video', 'video', [['auto', 'Automatic'], ['safe', 'Safe (H.264, 1080p, no HDR)']], 'Use this if video will not decode. Applies from the next title.', 'caps'),
          pick('Plain mode', 'plain', ONOFF, 'Turns off ad skipping, speed and every other playback feature, to check whether they cause a problem.')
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
      var l = el('div', 'display:flex;margin-bottom:.35vh;');
      l.appendChild(el('span', 'flex:0 0 12vw;color:#8d96a3;', name));
      l.appendChild(el('span', 'flex:1;font-weight:600;overflow-wrap:anywhere;color:' + (bad ? '#ff8f7a' : '#fff') + ';', text));
      diagBox.appendChild(l);
    }
    function drawDiag() {
      if (!diagOpen || !mount()) return;
      while (diagBox.firstChild) diagBox.removeChild(diagBox.firstChild);
      var b = boot.report(), v = video, seg = curSeg();
      var f = failure;
      diagBox.appendChild(el('div', 'font-size:3.6vh;font-weight:700;margin-bottom:1.2vh;color:' + (b.ok && !f ? GREEN : '#ff8f7a') + ';', 'Hulu mod ' + VERSION + ' - ' + (f ? 'Playback failed' : b.text)));
      if (f) {
        if (f.advice) diagBox.appendChild(el('div', 'font-size:2.7vh;font-weight:700;margin-bottom:1.2vh;padding:1vh 1.2vw;border-radius:.8vh;' + (offer ? 'background:' + GREEN + ';color:#04130b;' : 'background:rgba(255,255,255,.1);'), f.advice));
        line('Error', f.why, true);
        if (f.why2 && f.why.indexOf(f.why2) < 0) line('Hulu says', (f.code || '') + ' ' + f.why2, true);
        line('Playing', f.now);
        line('Part before', f.before);
        line('Played', f.played + ' in total before the error');
        line('Last actions', f.acts);
      }
      var yes = [], no = [], wait = [];
      Object.keys(LABEL).forEach(function (k) { (hooks[k] === true ? yes : hooks[k] === false ? no : wait).push(LABEL[k]); });
      line('Hooks found', yes.join(', ') || (wait.length ? 'waiting for Hulu app' : 'none'), !yes.length);
      line('Hooks missing', no.join(', ') || 'none', no.length > 0);
      var s = Object.keys(shims).map(function (k) { return (/\.js$/.test(k) ? k : k.split('.').pop()) + ' (' + shims[k] + ')'; });
      line('Shims used', s.join(', ') || 'none');
      line('Asked Hulu for', declared || 'nothing yet');
      line('Hulu DRM', f ? f.drm : drmNow || 'not started');
      line('Sound support', drm.audio);
      line('Widevine', drm.widevine, !/^supported/.test(drm.widevine));
      line('PlayReady', drm.playready);
      if (!f) line('Video', v ? videoText(v) : 'no video on screen');
      if (!f && parts.length) line('Playing', partText(parts[parts.length - 1]));
      if (!f) line('Player state', seg ? (seg.className || '?') + (inAd(seg) ? ' - AD' : '') + (isLive() ? ' - live' : '') : 'idle');
      if (!f) line('Media error', info.mediaError || 'none', !!info.mediaError);
      line('Playback error', info.playError || 'none', !!info.playError);
      line('JS error', info.jsError || 'none', !!info.jsError);
      line('Load error', info.loadError || info.bootError || 'none', !!(info.loadError || info.bootError));
      line('Mod error', info.modError || 'none', !!info.modError);
      line('Ads skipped', count.ads + ' this session, ' + count.totalAds + ' in total');
      line('Settings', 'ads ' + cfg.adMode + '/' + cfg.skipMethod + (cfg.skipMethod === 'fast' ? ' ' + cfg.fastRate + 'x' : '') + ', promos ' + cfg.promoMode + ', intro ' + cfg.introMode + ', recap ' + cfg.recapMode + ', speed ' + cfg.speed + 'x, sound ' + cfg.audio + ', video ' + cfg.video + ', plain ' + (cfg.plain ? 'ON' : 'off') + ', max ' + (cfg.maxBitrate ? cfg.maxBitrate / 1e6 + ' Mbps' : 'none'));
      line('Browser', clean((/(Tizen [\d.]+)/.exec(navigator.userAgent) || ['', 'not Tizen'])[1] + ', Chrome ' + ((/Chrome\/(\d+)/.exec(navigator.userAgent) || /(\d+)\.\d+\.\d+\.\d+/.exec(navigator.userAgent) || ['', '?'])[1]) + ', ' + innerWidth + 'x' + innerHeight + ', ' + location.hostname));
      diagBox.appendChild(el('div', 'position:absolute;left:3vw;bottom:2.4vh;font-size:2.2vh;color:#8d96a3;', 'Channel Down / Blue / Back: close   |   Channel Up / Green: menu'));
      diagBox.style.display = 'block';
    }
    function prompt(text) { if (!mount()) return; promptBox.style.display = text ? 'block' : 'none'; if (text) promptBox.textContent = text; }
    function cover(left) {        // null = off; otherwise seconds of ads left
      if (!coverBox) return;
      coverBox.style.display = left === null ? 'none' : 'block';
      if (left !== null) coverText.textContent = left > 0 ? left + ' s of ads left' : '';
    }
    function showDiag(auto) { guard('probe', probe)(); close(); diagOpen = true; diagAuto = !!auto; drawDiag(); if (!mount()) diagOpen = false; }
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
      diagIsOpen: function () { return diagOpen; }, diagIsAuto: function () { return diagAuto; }, cover: cover, prompt: prompt, showDiag: showDiag, hideDiag: hideDiag, drawDiag: drawDiag,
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

  // ----------------------------- support queries, run only when diagnostics is first opened. Nothing is created or changed.
  var drm = { widevine: 'checking', playready: 'checking', audio: 'checking' }, probed = false;
  function mse(t) { try { return !!window.MediaSource && MediaSource.isTypeSupported(t); } catch (e) { return false; } }
  function ask1(system, audioType, level) {
    return navigator.requestMediaKeySystemAccess(system, [{ initDataTypes: ['cenc'], videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.64001F"', robustness: level || '' }],
      audioCapabilities: [{ contentType: audioType, robustness: '' }] }]).then(function () { return true; }, function () { return false; });
  }
  function probe() {
    if (probed) return;
    probed = true;
    var AAC = 'audio/mp4; codecs="mp4a.40.2"', EC3 = 'audio/mp4; codecs="ec-3"', wv = 'com.widevine.alpha', yes = function (b) { return b ? 'yes' : 'no'; };
    if (!navigator.requestMediaKeySystemAccess) { drm.widevine = drm.playready = 'no EME in this browser'; drm.audio = 'AAC ' + yes(mse(AAC)) + ', EC-3 ' + yes(mse(EC3)); return; }
    ask1(wv, AAC).then(function (ok) {
      if (!ok) { drm.widevine = 'NOT supported'; return undefined; }
      var levels = ['HW_SECURE_ALL', 'HW_SECURE_DECODE', 'HW_SECURE_CRYPTO', 'SW_SECURE_DECODE', 'SW_SECURE_CRYPTO'];
      return (function next(n) { return n >= levels.length ? 'none named' : ask1(wv, AAC, levels[n]).then(function (y) { return y ? levels[n] : next(n + 1); }); })(0)
        .then(function (l) { drm.widevine = 'supported, best level ' + l; });
    }).then(function () { return Promise.all([ask1(wv, AAC), ask1(wv, EC3)]); }).then(function (x) {
      drm.audio = 'AAC ' + yes(mse(AAC)) + ' (with Widevine ' + yes(x[0]) + '), EC-3 ' + yes(mse(EC3)) + ' (with Widevine ' + yes(x[1]) + ')';
      return ask1('com.microsoft.playready.recommendation', AAC).then(function (y) { return y || ask1('com.microsoft.playready', AAC); });
    }).then(function (y) { drm.playready = y ? 'supported' : 'NOT supported'; }).catch(function (e) { modErr('probe', e); });
  }

  // -------------------------------------------------------------------- boot
  var boot = (function () {
    var done = false, warned = false, kicked = false, watching = false, RELOAD = 'huluTvMod.reloaded';
    function loaded() { var b = window.hboot && window.hboot.bootstrap; return !!(b && b._manifest && b._scriptsLoaded >= b._manifest.scripts.length); }
    function reason() {
      if (info.bootError) return 'Hulu failed to start: ' + info.bootError;
      if (!window.hboot) return 'Hulu page did not load (network, or Hulu moved the app)';
      if (!window.hboot.bootstrap._manifest) return 'Hulu never started: TV network info did not arrive';
      if (!loaded()) return 'Hulu app file is still downloading';
      if (crashed()) return 'Hulu could not start' + (info.jsError ? ': ' + info.jsError : '');
      if (document.getElementById('boot-page')) return 'Hulu is stuck on its splash screen';
      return 'Hulu shows nothing';
    }
    // Hulu's own crash page, or an app file that threw before it defined its player
    function crashed() { return /^\s*Load Failure/.test(document.body && document.body.innerText || '') || bundleSeen && hooks.psm === false && hooks.control === false && !!info.jsError && !document.querySelector('video'); }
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
      if (loaded() && !info.bootError && !crashed() && !document.getElementById('boot-page') && document.body && document.body.innerText.trim()) {
        done = true;
        try { sessionStorage.removeItem(RELOAD); } catch (e) { /* private */ }
        if (ui.diagIsAuto()) ui.hideDiag();
        toast('Hulu mod ' + VERSION + (hooks.ads ? ' on' : ' on, but ad skipping is unavailable') + ' - Channel Up for menu', 6000);
        return;
      }
      if (!warned && (age > 20000 || info.bootError || crashed() && age > 3000)) { warned = true; ui.showDiag(true); }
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
    else if (ui.diagIsOpen() && (c === 13 || (c >= 37 && c <= 40))) { used = true; if (c === 13 && !ev.repeat && offer) takeOffer(); }   // Hulu's own dialog is hidden behind this panel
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
    guard('sample', sample)(); guard('run', trackRun)();
    followAds(video);
    var paused = !!video && video.paused && video.readyState > 1 && !video.ended;
    if (!paused) pausedAt = 0; else if (!pausedAt) pausedAt = Date.now();
    var dimmed = cfg.dim && paused && !ui.isOpen() && !ui.diagIsOpen() && Date.now() - Math.max(pausedAt, lastKey) > cfg.dimAfter * 1000;
    ui.overlays(!!video && !video.paused, dimmed);
    ui.drawDiag();
  }), 500);

  mod.state = function () {     // for tests and remote debugging; no personal data
    return { hooks: hooks, shims: shims, cfg: cfg, info: info, drm: drm, boot: boot.report(), ads: count.ads, declared: declared, audio: cfg.audio, failure: failure && Object.assign({}, failure, { asset: undefined }), parts: parts.map(partText), offer: offer && offer.key, menu: ui.isOpen(), diag: ui.diagIsOpen(), hold: !!hold, holdKind: hold && hold.kind, pass: pass && { ads: pass.names.length, tries: pass.tries, age: Date.now() - pass.at }, lastPass: lastDone, prompt: !!ask };
  };
})();
