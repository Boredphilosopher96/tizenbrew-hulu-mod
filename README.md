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
- **Live TV:** ads are skipped when you are far enough behind live, otherwise muted. They cannot be skipped at the live edge.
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

If "ad breaks" is listed under *Hooks missing*, Hulu has changed its app. The mod then leaves playback alone until it is updated.

## Limits

This relies on method names inside Hulu's app (written against 1.190.0) and can stop working when Hulu updates it.

Not affiliated with Hulu, Disney or Samsung. MIT licence.
