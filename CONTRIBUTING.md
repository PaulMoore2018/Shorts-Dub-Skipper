# Contributing

## Running it

There is no build step. Load the folder as an unpacked extension (`brave://extensions` or
`chrome://extensions` → Developer mode → Load unpacked) and reload it after any change.

```bash
npm test        # or: node test/run-tests.js
```

The suite has no dependencies and needs only Node.

## Where to make a change

- **Verdict logic** → `src/decide.js`. Pure, no DOM, loaded by both the extension and the
  tests. Any change here should come with a fixture.
- **Reading YouTube's data** → `src/interceptor.js` (MAIN world).
- **DOM work: finding the active Short, scrolling, muting** → `src/content.js` (ISOLATED).

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the world boundary and why it matters —
the two content scripts cannot see each other's JS context.

## Testing against real data

Detection bugs are hard to reason about from first principles, and this project has already
shipped two fixes that looked correct and were not. Prefer evidence:

1. Turn on **Log decisions to the console** in the options page.
2. Capture the audio tracks for the failing Short with the snippet in
   [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md).
3. Add the observed shape to `FIXTURES` in `test/run-tests.js`, named after the case.
4. Make the test fail, then fix the code.

Fixtures are fed through the **real interceptor**, not hand-written summaries, so a change to
either half shows up in the tests.

## House rules learned the hard way

- **Verify fields against a live response.** `isAutoDubbed` looks like exactly the right
  field and does not exist; code keyed off it silently never fires.
- **Don't trust a selector.** YouTube's Shorts markup has already broken
  `#navigation-button-down` and `ytd-reel-video-renderer[is-active]`. Verify the effect
  (did the video id change?) rather than the selector.
- **Prefer "stop skipping" over "skip the wrong thing".** When classification fails, keep the
  Short. Any new signal needs a guard against over-firing — see the mirror and
  multi-language fixtures.
- **Watch the ordering around `busy` and `currentId`.** The skip changes the URL, so the next
  Short arrives mid-evaluation. `docs/ARCHITECTURE.md` describes the race this caused.

## Assets

`icons/*.png` are rendered from `assets/icon.svg`; don't edit the PNGs directly.

```bash
for s in 16 32 48 128; do rsvg-convert -w $s -h $s assets/icon.svg -o icons/icon$s.png; done
rsvg-convert -w 512 -h 512 assets/logo.svg   -o assets/logo.png
rsvg-convert -w 960 -h 260 assets/banner.svg -o assets/banner.png
```

Check the 16 px icon after any change — it is the size that breaks first.

## Releasing

1. Update `CHANGELOG.md`, explaining *why*, not just what.
2. Bump `version` in `manifest.json`.
3. `npm test`
4. Tag `vX.Y.Z`.
