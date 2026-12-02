# Troubleshooting

## Turn on the log first

Options → **Log decisions to the console**, then open DevTools (F12) on a Shorts page. Every
decision is printed with the reason behind it, prefixed `[dub-skipper]`.

```
[dub-skipper] ready {enabled: true, mode: 'playing-dub', …}
[dub-skipper] now on Laznxhm2I1U
[dub-skipper] tracks for Laznxhm2I1U dubbed not-the-original-track (2) […]
[dub-skipper] advanced via next-button
```

`ERR_BLOCKED_BY_CLIENT` errors against `log_event`, `stats/qoe` and `ptracking` are your ad
or tracker blocker eating YouTube telemetry. Unrelated to this extension.

## Reading the log

| Line | Meaning |
| --- | --- |
| `tracks for <id> <verdict> <reason>` | A player response was seen and decided. Verdict cached. |
| `tracks for <id> … []` | Seen, no audio-track annotations — not dubbed. Normal for most Shorts. |
| `<id> unknown default-track-unclassified` | Nothing usable; the Short was deliberately kept. |
| `now on <id>` | The active Short changed. |
| `advanced via <strategy>` | Skip succeeded. |
| `advanced (late) before <fn>` | A previous strategy landed as its wait expired; no extra Short was advanced. |
| `strategy unavailable: <fn>` | That strategy found nothing to act on, so it fell through. |
| `strategy did not advance: <fn>` | It fired, but the Short didn't change. |
| `tier-1 strategies fired without advancing` | YouTube ignored the navigation request; the forced scroll was **not** attempted, by design. |
| `retrying skip for <id>` | First attempt failed; retrying after 400 ms. |
| `bounced back to <id> - skipping again` | The reel returned to a skipped Short. |
| `giving up after N attempts` | Bounce retries exhausted; the Short is left alone. |
| `DOM report` | All strategies failed; see below. |
| `no track data; leaving alone` | No player response ever arrived for this Short. |

## Dubbed Shorts aren't being skipped

Check the verdict line for that Short.

**No `tracks for <id>` line at all.** The player response never passed through — typically
served from cache before the extension loaded. Reload the page. If it happens consistently,
YouTube may be using an endpoint the interceptor doesn't match.

**Verdict is `unknown`.** Classification had nothing to work with. Paste this into the console
on that Short to see the raw tracks:

```js
(() => {
  const el = document.querySelector('#shorts-player') || document.querySelector('#movie_player');
  const pr = (el && el.getPlayerResponse && el.getPlayerResponse()) || window.ytInitialPlayerResponse;
  const seen = new Map();
  for (const f of (pr?.streamingData?.adaptiveFormats || [])) {
    if (!f.audioTrack) continue;
    const u = f.url || f.signatureCipher || '';
    let acont = (u.match(/acont(?:=|%3D|%253D)([a-z-]+)/i) || [])[1] || null;
    if (!acont) { try { acont = (decodeURIComponent(u).match(/acont=([a-z-]+)/i) || [])[1] || null; } catch (e) {} }
    seen.set(f.audioTrack.id, {
      id: f.audioTrack.id,
      name: f.audioTrack.displayName,
      isDefault: !!f.audioTrack.audioIsDefault,
      acont
    });
  }
  console.log('video:', pr?.videoDetails?.videoId, '| channel:', pr?.videoDetails?.author);
  console.table([...seen.values()]);
})()
```

What the result tells you:

- **No rows** — the Short has one audio track and genuinely isn't dubbed.
- **`acont` populated** — classification should be high-confidence; if the verdict was still
  `unknown`, that's a bug worth reporting with the table.
- **`acont` null, one track named "… original", another named plainly** — the elimination rule
  should fire. If it didn't, report it.
- **`acont` null and no track mentions "original" in any language** — nothing distinguishes
  the tracks. This is the genuine limit; `skipUnknown` will skip these, at the cost of also
  skipping real multi-language videos.

**Verdict is `clean` with reason `default-track-is-original`.** Working as intended: a dub
exists but YouTube gave you the original audio. Use `any-dub` mode if you want these skipped
too.

**Channel on the allow-list.** The log says `channel on allow list`.

## It detects but can't scroll

Look for `all skip strategies failed` followed by the DOM report. The report prints:

- `shortsTags` — the shorts/reel custom elements present
- `navigationIds` — every `[id*="navigation"]` node and whether it's visible
- `labelledButtons` — visible buttons with accessible labels and their vertical positions
- `activeRenderer` / `rendererCount` / `playerFound`

That is enough to correct the selectors. YouTube's Shorts markup changes regularly — it has
already broken `#navigation-button-down` and `ytd-reel-video-renderer[is-active]` once.

If instead you see `tier-1 strategies fired without advancing`, YouTube received the
navigation request and declined it. The forced scroll is deliberately *not* attempted there,
because doing so mid-animation can snap the reel back.

## It skips too far

Usually two strategies firing in sequence. The URL is re-checked before each strategy and
`advanced (late)` is logged when a previous one landed slowly, so this should be rare. A
single wheel event and a single keypress target are used for the same reason. If it persists,
the log order shows which two fired.

## It scrolls back to the dubbed Short

Expect `bounced back to <id> - skipping again`. It retries up to three times, then leaves it
alone rather than fighting YouTube indefinitely.

Note that deliberately scrolling *back* to a dubbed Short is indistinguishable from a bounce,
so it will be re-skipped up to three times.

## Audio plays briefly

Shorts whose verdict arrived during prefetch should be silent. The first Short after a cold
page load has nothing prefetched, so a brief sound is expected.

If every Short is audible for about a second, check whether the verdict line appears *before*
or *after* `now on <id>`. Before means prefetch is working and the delay is elsewhere; after
means verdicts aren't arriving early and the wait loop is doing the work.

Also check **Pause before scrolling** is 0 — saved settings override changed defaults, so an
older install may still carry 150 ms.

## Everything stopped

`Dub Skipper paused after N skips in a row` — the runaway guard. Scroll or press a key to
resume, or raise the limit in settings.
