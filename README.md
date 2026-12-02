<p align="center">
  <img src="assets/banner.png" alt="Shorts Dub Skipper" width="720">
</p>

<p align="center">
  <a href="#install"><img alt="Chrome &amp; Brave" src="https://img.shields.io/badge/Chrome%20%7C%20Brave-Manifest%20V3-e83a3a"></a>
  <a href="CHANGELOG.md"><img alt="Version" src="https://img.shields.io/badge/version-1.7.0-blue"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-green"></a>
  <a href="#tests"><img alt="Tests" src="https://img.shields.io/badge/tests-32%20passing-brightgreen"></a>
</p>

YouTube auto-dubs Shorts with an AI voice and plays that dub by default when it matches your
interface language. This extension notices and scrolls to the next Short, so you don't sit
through a synthetic voice reading over someone's video.

It does **not** try to switch the audio back to the original — Shorts frequently expose no
audio-track picker at all. It moves on.

---

## Install

No build step. Load it as an unpacked extension.

**Brave**

1. Open `brave://extensions`
2. Enable **Developer mode** (top right)
3. **Load unpacked** → select this folder (the one containing `manifest.json`)

**Chrome** — identical, at `chrome://extensions`.

Open `youtube.com/shorts` and scroll. The toolbar badge counts the day's skips.

## Permissions

`storage`, and a content script on `https://www.youtube.com`. That is all.

**No `host_permissions`** are requested — they were removed in 1.7.0 once it was clear
nothing needed them. The extension makes no network requests of its own, uses no `chrome.tabs`
or `chrome.scripting`, loads no remote code, and collects nothing. See [PRIVACY.md](PRIVACY.md)
and, for Web Store submission notes, [docs/STORE-LISTING.md](docs/STORE-LISTING.md).

## What it does

- Detects the AI dub from YouTube's own player data, not from guesswork about the video
- Skips before you hear it, using verdicts computed while the Short is still being prefetched
- Leaves anything it cannot classify **alone**, rather than skipping on suspicion
- Recovers when YouTube bounces the reel back to a Short it already skipped
- Keeps a channel allow-list, so creators you want to hear are never skipped

## How detection works

When a video has dubs, YouTube returns one set of formats per audio track, each tagged with
an `audioTrack` object (`id`, `displayName`, `audioIsDefault`), and marks the track matching
your interface language as the default. That default is what you hear.

Tracks are classified from four signals, strongest first:

| Signal | Example | Confidence |
| --- | --- | --- |
| `acont` in the media URL's `xtags` | `acont=dubbed:lang=en` vs `acont=original:lang=es` | high |
| On-screen "auto-dubbed" label | rendered by YouTube in the Shorts UI | high |
| Track display name | "English (US) - auto-dubbed" vs "Spanish (US) original" | medium |
| Elimination against the labelled original | playing `en-US.10` "English (US)" while `es-US.4` says "original" | medium |
| Track id suffix | `en-US.10` dub vs `es-US.4` original | low (off by default) |

Two findings worth knowing, both of which cost real debugging:

- **There is no `isAutoDubbed` field** in real player responses. It looks like the obvious
  thing to check and code keyed off it silently never fires.
- **`acont` is often absent.** Plenty of Shorts arrive with no `url` or `signatureCipher` on
  the audio formats, and YouTube names dubs plainly ("English (US)") while annotating only
  the original ("Spanish (US) original") — defeating both of the first two checks. The
  elimination rule exists for exactly that case: YouTube marks exactly one track as the
  original, so if another track is confidently the original and isn't the one playing, the
  one playing is a dub.

Full detail in [docs/DETECTION.md](docs/DETECTION.md).

## Settings

Click the toolbar icon for the on/off switch, the mode, and recent skips. **All settings**
opens the full page.

| Setting | Default | What it does |
| --- | --- | --- |
| When to skip | A dub is playing | `playing-dub` skips only when the track YouTube chose for you is a dub. `any-dub` skips every Short offering a dub, even where you'd hear the original. |
| Also skip unclassifiable Shorts | off | On, you lose Shorts that were never dubbed; off, an occasional dub gets through. |
| Ignore weak guesses from track ids | on | The `en-US.10` / `es-US.4` pattern is observed, not documented. |
| Mute while deciding | on | Silences a Short whose verdict is still unknown. |
| Pause before scrolling | 0 ms | Only applies to Shorts whose verdict had to be waited for. |
| Give up deciding after | 1500 ms | How long to wait for audio-track data before leaving the Short alone. |
| Stop after N skips in a row | 15 | Safety net for a dub-heavy feed. Scroll or press a key to resume. |
| Never skip these channels | — | One per line: channel name, `@handle`, or channel id. |
| Log decisions to the console | off | Prints every verdict and the reason for it. Start here when something looks wrong. |

## Scrolling to the next Short

Strategies run in two tiers, each verified by checking whether the URL's video id actually
changed:

**Tier 1** asks YouTube to navigate and lets it run its own animation — the next-video
button (found by accessible label, not a fixed id), a synthetic wheel event, then
`ArrowDown` with the player focused.

**Tier 2** moves the scroll container by hand, and runs *only* when nothing in tier 1 was
available. Forcing `scrollTop` while YouTube is mid-transition fights its animation and can
snap the reel back to where it started.

YouTube's Shorts markup changes regularly, so verify-then-fall-through is what keeps this
working when a selector goes stale. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Tests

```bash
npm test        # or: node test/run-tests.js
```

32 assertions, no dependencies. They run the real interceptor against realistic player
responses and check the verdicts that come out. Two caught genuine bugs:

- URLs nested in `signatureCipher` are percent-encoded **twice** (`acont%253Ddubbed`), so
  the tag was being missed.
- A plain-named dub playing beside a labelled original, with no `acont` anywhere — taken
  from a Short that failed in the wild. The mirror case and a genuine multi-language case
  guard the fix against over-firing.

## Known limits

- Detection depends on YouTube's response shape. If they rename `audioTrack` or drop
  `acont`, classification degrades to the name check and then to undecided — so Shorts stop
  being skipped rather than the wrong ones getting skipped.
- A Short whose player response never passes through (served from cache before the extension
  loads) is left alone after a live-player probe fails, rather than guessed at.
- The first Short after a cold page load has nothing prefetched, so it may be briefly
  audible.
- Shorts only; the main watch page is untouched. To force original audio on regular videos,
  that's a different job — extensions such as *YouTube Original Audio* strip dub tracks from
  the response so the player picks the original.

## Documentation

- [docs/DETECTION.md](docs/DETECTION.md) — the signals, confidence levels, and why each exists
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — file layout, world boundary, message flow, timing
- [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) — reading the debug log, DOM reports, common causes
- [docs/STORE-LISTING.md](docs/STORE-LISTING.md) — Web Store permission justifications and listing copy
- [PRIVACY.md](PRIVACY.md) — privacy policy
- [CHANGELOG.md](CHANGELOG.md) — what changed and why
- [CONTRIBUTING.md](CONTRIBUTING.md)

## Licence

[MIT](LICENSE).

Not affiliated with YouTube or Google.
