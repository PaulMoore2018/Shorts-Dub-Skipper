# Changelog

All notable changes to this project are documented here.
Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## [1.7.0] — 2026-12-02

Permission footprint reduced, for Web Store review.

### Removed
- **`host_permissions`.** It was redundant: nothing in the extension's own context makes
  network requests or uses `chrome.tabs`, `chrome.scripting`, `webRequest` or
  `declarativeNetRequest`. The `window.fetch` patching runs in the page's JS context
  (`world: "MAIN"`), which needs no host permission, and a content script's ability to run
  comes from its own `matches`. Declaring it added review surface and bought nothing.

### Changed
- Content script matches narrowed from three patterns with a scheme wildcard
  (`*://www.youtube.com/*`, `*://m.youtube.com/*`, `*://www.youtube-nocookie.com/*`) to a
  single origin, `https://www.youtube.com/*`. The mobile site is not served to desktop
  browsers and the nocookie embed domain has no Shorts reel.
  The path cannot be narrowed to `/shorts/*`: YouTube is a single-page app, so navigating
  into a Short from elsewhere on the site changes the URL without loading a document, and a
  path-scoped content script would never be injected.

### Added
- `PRIVACY.md`, publishable as the privacy policy URL.
- `docs/STORE-LISTING.md` — permission justifications, data disclosures and listing copy.
- `npm run build:store`, which packages only the files the extension loads.

## [1.6.0] — 2026-12-02

Packaging and documentation release. No behavioural changes.

### Added
- Logo and icon set, authored as SVG in `assets/` and rendered to PNG, so the icons have a
  single source of truth.
- `docs/DETECTION.md`, `docs/ARCHITECTURE.md`, `docs/TROUBLESHOOTING.md`.
- `CHANGELOG.md`, `CONTRIBUTING.md`, `LICENSE` (MIT), `package.json` (`npm test`).
- Rewritten README with install, settings reference and known limits.

### Changed
- Toolbar icon is now a solid accent fill with bold forms, so it stays legible at 16 px and
  visible on both light and dark toolbars. The previous dark icon disappeared on dark
  toolbars and turned to mush when scaled down.

## [1.5.0] — 2026-12-02

### Fixed
- **The reel bouncing back to a skipped Short.** Strategies were a flat list with a 700 ms
  window each; when one fired but YouTube's transition ran longer, the next fired on top of
  it — and the last two force `scrollTop`, which fights YouTube's animation and can snap the
  reel back. Split into two tiers: tier 2 (forced scrolling) now runs only when nothing in
  tier 1 was available, and a strategy that fires gets 1.2 s.
- **Being parked on a dub after a bounce.** A skipped Short was recorded as `handled`, so
  landing back on it meant the extension refused to act. Dubbed Shorts now stay eligible for
  retry, bounded to 3 attempts, with an explicit bounce check at 700 ms and 1.6 s.
- `wheelDown` dispatched two wheel events and `focusAndArrow` dispatched the keypress to the
  player *and* three ancestors. Since those events bubble, YouTube received the same keypress
  up to four times and could advance several Shorts. Both now fire once.

## [1.4.0] — 2026-12-02

### Fixed
- **Only the first of several back-to-back dubbed Shorts was skipped.** The skip changes the
  URL, so the next Short arrives while the previous evaluation still holds `busy`. `tick()`
  committed `currentId` to the new Short, `evaluate()` then bailed on `busy`, and the Short
  was marked as seen without ever being evaluated — with no later tick able to pick it up.
  `tick()` no longer commits `currentId` mid-evaluation, and `evaluate()` hands control back
  when it finishes so runs chain. This also explains the intermittent single-Short failures.
- **Pausing before scrolling.** A paused Short shows YouTube's play overlay, which can absorb
  the first wheel or arrow input as "resume" rather than navigation. Silencing is now
  mute-only, applied to every video element rather than just the apparently-active one.

### Added
- One retry after 400 ms when a skip fails — a Short at the end of a loaded batch has no next
  control until YouTube fetches more.
- The URL is re-checked before each strategy, so a slow-but-successful strategy can't cause
  the next one to advance an extra Short.

## [1.3.0] — 2026-12-02

### Added
- **Verdicts computed on prefetch.** YouTube fetches upcoming Shorts in advance, so verdicts
  are now decided and cached as the data arrives. A known-dubbed Short skips the instant it
  lands, with no wait.
- **On-screen "auto-dubbed" label** as a detection signal, read synchronously from the DOM.
  Only counts when the element is within the viewport, since neighbouring Shorts are in the
  DOM too.
- **Fast navigation signal.** The isolated world can't observe the page's `history.pushState`
  calls, so the interceptor patches them in the MAIN world and forwards the event.

### Changed
- Silence is applied *before* the scroll rather than after the decision, which is what let a
  second of dub audio through.
- Navigation poll 150 ms → 60 ms as a backstop.
- Defaults: `skipDelayMs` 150 → 0, `muteWhileDeciding` false → true. Saved settings override
  these, so existing installs keep their old values.

## [1.2.0] — 2026-12-02

### Fixed
- **Skip strategies rewritten.** `#navigation-button-down` and
  `ytd-reel-video-renderer[is-active]` no longer match current Shorts markup, and `scrollBy`
  was never going to work since the reel moves under a CSS transform rather than in a
  scrolling container.
- Strategies now distinguish *unavailable* from *fired but didn't advance*; previously an
  unavailable strategy logged nothing at all, hiding the real failure.

### Added
- Next control located by accessible label in ~15 languages instead of a fixed id.
- Synthetic wheel event, and `ArrowDown` with the player focused first.
- A **DOM report** printed when every strategy fails, listing shorts/reel element tags,
  navigation ids and labelled buttons.

## [1.1.0] — 2026-12-02

### Fixed
- **Dubs with no `acont` tag were never skipped.** Where the audio formats carry no `url` or
  `signatureCipher` there is no `acont` to read, and YouTube names dubs plainly ("English
  (US)") while annotating only the original ("Spanish (US) original") — defeating both the
  URL and name checks, leaving only the id-suffix guess, which is disabled by default.
  Added the **elimination rule**: YouTube marks exactly one track as the original, so if
  another track is confidently the original and isn't the one playing, the one playing is a
  dub. Applies to `any-dub` mode too, which had the same blind spot.
- Objects merely resembling a player response could be reported with implausible video ids;
  ids shorter than 8 characters are now rejected.

## [1.0.0] — 2026-12-01

Initial release.

- Detection from `/youtubei/v1/player` and the reel watch endpoint, classifying audio tracks
  by `acont`, display name, and (optionally) track-id suffix.
- Two modes: skip when a dub is playing, or skip any Short offering a dub.
- Channel allow-list, runaway guard, toolbar badge, popup and options pages.
- 27 dependency-free assertions. The `signatureCipher` fixture caught a real bug: URLs nested
  there are percent-encoded twice (`acont%253Ddubbed`).
