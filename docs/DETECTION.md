# Detection

How the extension decides that a Short is playing an AI auto-dub.

## The data YouTube gives us

When a video has dub tracks, the `/youtubei/v1/player` response returns one set of formats
per audio track. Each audio format carries an `audioTrack` object:

```jsonc
{
  "itag": 140,
  "url": "https://…/videoplayback?…&xtags=acont%3Ddubbed%3Alang%3Den&…",
  "audioTrack": {
    "id": "en-US.10",
    "displayName": "English (US)",
    "audioIsDefault": true
  }
}
```

A typical dubbed Short looks like this:

| `audioTrack.id` | `displayName` | `audioIsDefault` |
| --- | --- | --- |
| `en-US.10` | English (US) | `true` |
| `es-US.4` | Spanish (US) original | `false` |

`audioIsDefault` marks the track matching the requester's interface language — that is the
one the player will actually play. So the question "will I hear a dub?" is really "is the
default track a dub?".

## Signals, and why each one exists

### 1. `acont` in the media URL — high confidence

The format URL carries `xtags=acont=original:lang=en` for the original and
`acont=dubbed:lang=xx` for a dub. This is the signal to trust where it exists:

- it isn't localised, unlike `displayName`
- it doesn't depend on the request's interface language, unlike `audioIsDefault`

Watch out: when the URL is nested inside `signatureCipher`, it is percent-encoded a second
time, so the tag appears as `acont%253Ddubbed`. The matcher accepts the raw, encoded and
double-encoded forms. Missing this caused a real bug, now covered by a test.

### 2. The on-screen "auto-dubbed" label — high confidence

YouTube renders this in the Shorts UI. It is unambiguous and readable synchronously from the
DOM, with no network data required.

The catch: neighbouring Shorts are in the DOM too, so a naive text search would let the
*next* Short's label condemn the current one. A match therefore only counts when the element
is actually within the viewport.

### 3. The track display name — medium confidence

"English (US) - auto-dubbed" versus "Spanish (US) original". Localised, so the matcher
carries patterns for a number of languages ("synchronisiert", "doblado", "吹き替え", …). Used
when no URL is available.

### 4. Elimination against the labelled original — medium confidence

**This is the main path in practice, not a fallback.**

Many real Shorts arrive with no `url` and no `signatureCipher` on the audio formats, so there
is no `acont` to read. And YouTube names dubs plainly — "English (US)" contains nothing to
match on — while annotating only the original, "Spanish (US) original". Signals 1 and 3 both
come up empty.

But the set of tracks still answers the question. YouTube marks exactly one track as the
original. So if some *other* track is confidently the original and is not the one playing,
the track playing is a dub, by elimination. No guessing required.

The same reasoning applies in `any-dub` mode: a confident original sitting alongside other
tracks means those others are dubs, even when none of them says so.

### 5. The track id suffix — low confidence, disabled by default

`en-US.10` tends to be a dub and `es-US.4` the original. This pattern is observed rather than
documented, so `ignoreLowConfidence` discards it by default; a setting re-enables it. The
elimination rule covers the same cases with better evidence, which is why the default stays
conservative.

## What is *not* there

**`isAutoDubbed` does not exist in real player responses.** It looks exactly like the field
you would want, and it is easy to write a check against it that appears correct and silently
never fires. Verify any field like this against a live response before relying on it.

## Verdicts

`decide()` returns one of three verdicts:

- **`dubbed`** — skip
- **`clean`** — leave alone
- **`unknown`** — leave alone, unless `skipUnknown` is on

Reasons are reported alongside the verdict and appear in the debug log:

| Reason | Meaning |
| --- | --- |
| `single-audio-track` | No `audioTrack` annotations at all — nothing was dubbed |
| `default-track-is-dub` | The default track is a dub |
| `default-track-is-original` | The default track is the original, though a dub exists |
| `not-the-original-track` | Elimination: another track is the original, so this one is a dub |
| `on-screen-label` | YouTube's own "auto-dubbed" label, in the viewport |
| `player-reports-dub` / `player-reports-original` | The live player's selected track, which beats `audioIsDefault` when the user switched manually |
| `offers-dub-track` / `tracks-beside-the-original` | `any-dub` mode |
| `multi-track-no-dub` | Several tracks, none identifiable as a dub — probably real multi-language audio |
| `default-track-unclassified` | Nothing usable; left alone |

## Deliberate conservatism

When classification fails the extension keeps the Short. The failure mode is "stops
skipping", never "skips the wrong things". Two cases are specifically guarded in the tests:

- **Mirror case** — the labelled original *is* the one playing, with a plainly-named dub
  alongside. Must not be skipped.
- **Genuine multi-language audio** — "English (US)" plus "French (France)", nothing marked
  original. Stays `unknown`, so it is kept rather than skipped on suspicion.

## Audio-description tracks

Tracks tagged `acont=descriptive`, or named as descriptive audio, are filtered out before any
verdict. They are not dubs and must not trigger a skip in either mode.
