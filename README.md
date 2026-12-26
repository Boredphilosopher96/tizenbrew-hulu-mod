# Hulu mod for TizenBrew

Opens Hulu's own Samsung TV app inside TizenBrew and adds ad skipping, playback speed and an on-screen menu.
You need a Hulu account. The mod does not touch sign-in, subscriptions or DRM.

## Remote

| Button | What it does |
| --- | --- |
| Channel Up (or Green) | Open / close the menu |
| Channel Down (or Blue) | Open / close diagnostics |
| Up, Down, Left, Right, OK, Back | Used by the menu only while it is open |
| OK during an ad | Skips the break, if Ad breaks is set to "Ask me" |

Channel Up / Down no longer page through Hulu's live guide.

## Features

- **Ad breaks:** skip automatically, ask, or play. Promos and bumpers have their own setting.
- **Skip method:** breaks are jumped, about half a second before they start. If Hulu reaches the ad first, it is muted and covered for a moment and then jumped. *Fast-forward* is the slower alternative.
- **Live TV:** ads are passed when you are far enough behind live, otherwise muted. They cannot be skipped at the live edge.
- **Intros and recaps:** skip automatically, show Hulu's button, or hide it. Needs Hulu's own markers.
- **End credits:** optionally go straight to the next episode of the same series.
- **"Still there?":** answered for you.
- **Pause screen ads:** hidden.
- **Speed:** 0.5x to 2x with a choice of step. Fixed at 1x on live TV.
- **Maximum bitrate:** from the next video.
- **Extras:** clock, screen dimming when paused, playback stats, diagnostics.

Settings are stored on the TV.

## If something goes wrong

If Hulu has not started after 20 seconds, the diagnostics screen opens by itself. Otherwise press Channel Down.
Take a photo of it and attach it to an issue.

If a title fails, the same screen shows what was playing and, where possible, a fix you can accept with OK. The choices are also in the menu under **Compatibility**:

| Setting | What it does |
| --- | --- |
| Sound | *Automatic* is Hulu's own choice, with Dolby. *Stereo AAC* asks for AAC only |
| Video | *Safe* asks for H.264 up to 1080p without HDR |
| Plain mode | Turns off every playback feature, to check whether the mod causes a problem |

If every title fails with "audio error during playing", the cause is the TizenBrew app, not this mod: the standard build cannot play protected sound. It needs a TizenBrew build with protected playback enabled.

If "ad breaks" is listed under *Hooks missing*, Hulu has changed its app. The mod then leaves playback alone until it is updated.

## Limits

This relies on method names inside Hulu's app (written against 1.190.0) and can stop working when Hulu updates it.

Used on one 2025 Samsung TV with Tizen 10. TizenBrew supports Tizen 3.0 (2017) and newer, and the mod checks for TV features
before using them, but it has not been tried on any other version. Hulu's app may itself not run on older TVs.

Not affiliated with Hulu, Disney or Samsung. MIT licence.
