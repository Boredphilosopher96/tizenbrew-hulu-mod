# tizenbrew-hulu-mod

A [TizenBrew](https://github.com/reisxd/TizenBrew) **site-modification** module for
Hulu web (`https://www.hulu.com`), built from scratch.

Its **first and main job is diagnostic**: it draws an on-screen status overlay
that answers the real open question — *does Hulu's DRM-protected video actually
play inside TizenBrew on a Samsung Tizen 9 TV?* It then makes a **best-effort**
attempt to skip/mute ads, and is honest in the overlay about what it can and
cannot do.

> **Why diagnostic first?** Hulu uses EME (Widevine / PlayReady) and may reject
> non-standard browsers, and it stitches many ads **server-side (SSAI)** into the
> same video stream. Nobody has confirmed Hulu playback in TizenBrew, so this
> module is designed so the **first load tells you the truth** instead of
> silently failing.

## Add it on your TV

TizenBrew → **Module Manager → Add GitHub module** →

```
Boredphilosopher96/tizenbrew-hulu-mod
```

Then open the **Hulu (Diagnostic)** module. It loads `https://www.hulu.com`.

## What the overlay shows

1. Module loaded + version + page URL + user-agent.
2. **EME probe** — `requestMediaKeySystemAccess` for `com.widevine.alpha` and
   `com.microsoft.playready` → **SUPPORTED / REJECTED** with the error text.
3. Whether Hulu is showing an **unsupported-browser / error** page (incl. error codes).
4. On playback — `<video>` present?, `readyState`, whether `currentTime` is
   **advancing**, buffered ranges, and any `MediaError` code/message.
5. **Ad state** detected (ad UI text / ad DOM containers / player flags) and a
   skipped-ads counter, with an explicit note that SSAI ads can't be truly removed.

## Remote buttons (Samsung color buttons)

| Button | Action |
| ------ | ------ |
| 🟢 GREEN | Toggle the overlay on/off |
| 🟡 YELLOW | Cycle ad-handling mode: `AUTO → SEEK → MUTE+SPEED → OFF` |
| 🔵 BLUE | Toggle a desktop-Chrome User-Agent spoof, then reload |
| 🔴 RED | Re-run the EME probe and clear the log |

## Ad handling (best effort, only if video plays)

- **SEEK** mode tries to jump past an ad period when the player exposes a
  seekable range beyond the current point.
- **MUTE+SPEED** (and `AUTO` fallback) mutes and raises `playbackRate` during a
  detected ad, then restores both afterward, and hides ad banner overlays.
- Because Hulu commonly uses **SSAI**, ads are part of the main stream and often
  can't be skipped at all — the overlay reports this plainly.

## How to read the result

- **Widevine or PlayReady SUPPORTED** *and* `video present` with
  `ADVANCING=YES` and `mediaError: none` → **Hulu DRM plays in TizenBrew.**
- **Both REJECTED**, or a `MediaError code 4 (SRC_NOT_SUPPORTED)` / code 3
  (DECODE), or an unsupported-browser page → **Hulu DRM does not play here**;
  try the BLUE user-agent spoof once, reload, and re-read the overlay.

## Technical notes

- `main.js` is a single plain ES2017 file injected into the Hulu page. No build
  step, no `node_modules` on the TV.
- Everything is wrapped in `try/catch`, driven by a 1 s poll loop plus a
  `MutationObserver`, and logged to the overlay.
- `package.json` uses `packageType: "mods"`, `websiteURL: https://www.hulu.com`,
  `main: main.js`, registers the color + media keys, and requests
  `evaluateScriptOnDocumentStart` so the UA spoof can apply before Hulu reads
  `navigator` (honored only if the engine supports it for mods).

## Status

Experimental / diagnostic. The DRM verdict is unknown until you read the overlay
on a real Tizen 9 TV. License: MIT.
