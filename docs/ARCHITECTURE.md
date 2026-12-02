# Architecture

## Files

```
manifest.json          MV3 manifest; two content scripts, two worlds
src/interceptor.js     MAIN world  - reads player responses, classifies tracks
src/decide.js          shared      - verdict logic, no DOM, unit-tested
src/content.js         ISOLATED    - tracks the active Short, performs the skip
src/background.js      service worker - toolbar badge only
ui/                    popup and options pages
assets/                logo sources (SVG) and rendered PNGs
icons/                 extension icons, rendered from assets/icon.svg
test/run-tests.js      dependency-free test suite
```

## The world boundary

This is the central structural fact. The extension runs **two** content scripts on YouTube:

- `src/interceptor.js` in the **MAIN** world — the page's own JS context. Only here can it
  see YouTube's `fetch`/`XHR` traffic, `ytInitialPlayerResponse`, the live player object, and
  the page's `history` calls.
- `src/content.js` in the **ISOLATED** world — the usual extension context, where
  `chrome.storage` and the rest of the extension APIs exist.

They share the DOM but not the JS context, so they talk over `window.postMessage`, tagged
with `__source` and validated against `event.source === window`.

```
          MAIN world                         ISOLATED world
  ┌──────────────────────┐            ┌────────────────────────┐
  │ interceptor.js       │            │ content.js             │
  │  patch fetch / XHR   │  tracks →  │  verdict cache         │
  │  read player response│            │  active-Short tracking │
  │  patch history       │   nav   →  │  skip strategies       │
  │  probe live player   │ ← probe    │  mute / unmute         │
  └──────────────────────┘            └────────────┬───────────┘
                                                   │ decide()
                                      ┌────────────┴───────────┐
                                      │ decide.js (pure)       │
                                      └────────────────────────┘
```

`decide.js` is loaded into the isolated world *and* required directly by the test suite, so
verdict logic is tested against the same code that ships.

## Messages

| Type | Direction | Payload |
| --- | --- | --- |
| `tracks` | MAIN → ISOLATED | `{videoId, author, channelId, title, tracks[], selectedKind?}` |
| `nav` | MAIN → ISOLATED | `{path, why}` — fired from patched `history.pushState`/`replaceState`, `popstate`, and the Navigation API |
| `probe-player` | ISOLATED → MAIN | request a reading from the live player object |

The interceptor never modifies a response. It reads, classifies, and forwards.

## Timing: why Shorts aren't audible

The original design decided on arrival, which left a second of dub audible. The current chain:

1. **Verdicts are computed on prefetch.** YouTube fetches upcoming Shorts while you watch the
   current one, so `tracks` messages for Shorts two or three swipes away arrive early. Each is
   decided immediately and cached in `verdicts`. By the time a Short is on screen its verdict
   is usually already known, and the skip happens with no wait at all.
2. **Navigation is an event, not a poll.** The isolated world cannot observe the page's own
   `history.pushState`, so the interceptor patches it in the MAIN world and forwards a `nav`
   message. A 60 ms poll remains as a backstop, since YouTube's own events fire
   inconsistently between the SPA router and reel scrolling.
3. **Silence first, scroll second.** Anything headed for a skip is muted *before* the scroll
   is attempted. Earlier versions also paused the video, which turned out to be a mistake: a
   paused Short shows YouTube's play overlay, and that can absorb the first wheel or arrow
   input as "resume" instead of passing it on as navigation. Muting only.
4. Every video element is muted rather than just the active one, because the element that is
   audible during a reel transition is not reliably the one that looks active. Mute flags are
   handed back once the next Short is up — YouTube recycles video elements between Shorts, so
   a stuck mute would silence a later one.

## The `busy` race

Worth understanding before touching `tick()`.

A `busy` flag stops two evaluations overlapping. But the skip itself is what changes the URL,
so the next Short always arrives *while* the previous evaluation is still running:

1. `performSkip(A)` is in flight → `busy === true`
2. the scroll lands, the URL becomes `B`
3. the poll fires `tick()`, which sees `B ≠ A`
4. if `tick()` commits `currentId = B` and then `evaluate(B)` bails on `busy`, `B` is marked
   as seen without ever being evaluated — and no later tick can pick it up, because
   `id === currentId`

That is what made back-to-back dubbed Shorts stop after the first one. So **`tick()` must not
commit `currentId` while an evaluation is in flight**, and `evaluate()` hands control back
with a `setTimeout(tick, 0)` when it finishes, letting a run of dubbed Shorts chain.

## Skip strategies

Two tiers, each attempt verified by checking whether the URL's video id actually changed.

**Tier 1** — ask YouTube to navigate, then let its own animation run:

1. `clickNextButton` — finds the control by accessible label (next/down in ~15 languages),
   scoped to the Shorts subtree, taking the lower of the two nav buttons. No dependence on
   `#navigation-button-down`, which has already changed once.
2. `wheelDown` — one synthetic wheel event. Modern Shorts advances on wheel input rather than
   by scrolling a container.
3. `focusAndArrow` — `ArrowDown`, with the player focused first, to a **single** target.
   These events bubble, so dispatching to the player and its ancestors delivers the same
   keypress several times and advances several Shorts.

**Tier 2** — move the scroll container by hand. Runs *only* when nothing in tier 1 was even
available, never as a follow-up to a tier-1 attempt that fired but was slow: forcing
`scrollTop` mid-animation fights YouTube's own scrolling and can snap the reel back to where
it started.

A strategy that fires gets a 1.2 s window; "unavailable" falls through immediately. On total
failure the extension prints a **DOM report** (shorts/reel element tags, `[id*="navigation"]`
nodes, labelled visible buttons) so stale selectors can be corrected from evidence.

## Bounce recovery

YouTube sometimes settles the reel back onto the Short just skipped. Since a skipped Short is
recorded as `handled`, refusing to retry would park the user on a dub — so a dubbed Short
stays eligible, bounded by `MAX_SKIP_ATTEMPTS` (3), and `watchForBounce` re-checks at 700 ms
and 1.6 s. The bound matters: without it a Short YouTube insists on returning to becomes an
endless fight.

## State

| Map | Keyed by | Purpose |
| --- | --- | --- |
| `summaries` | videoId | Track data from the interceptor |
| `verdicts` | videoId | Decisions computed on prefetch; cleared when settings change |
| `handled` | videoId | Settled verdicts, so a re-render doesn't re-skip |
| `attempts` | videoId | Skip attempts, bounding bounce retries |
| `silencedEls` | video element | Prior `muted` value, so it can be handed back |

All are capped at 400 entries and evict oldest-first.
