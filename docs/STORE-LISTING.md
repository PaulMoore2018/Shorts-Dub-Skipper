# Chrome Web Store submission

Text to paste into the Web Store dashboard, and the reasoning behind the manifest's
permission footprint.

## Why the "in-depth review" warning appears

The dashboard warns whenever an item can run on a website. Since v1.7.0 the manifest declares
the minimum that still works:

| | Before (≤1.6.0) | Now (1.7.0) |
| --- | --- | --- |
| `host_permissions` | `*://*.youtube.com/*` | **removed** |
| Content script matches | `*://www.youtube.com/*`, `*://m.youtube.com/*`, `*://www.youtube-nocookie.com/*` | `https://www.youtube.com/*` |
| `permissions` | `storage` | `storage` |

`host_permissions` was redundant. Nothing in the extension's own context makes network
requests or uses `chrome.tabs`, `chrome.scripting`, `webRequest` or `declarativeNetRequest`.
The `window.fetch` patching happens inside the page's own JS context (`world: "MAIN"`), which
needs no host permission, and a content script's ability to run is granted by its own
`matches`. Declaring the host permission added review surface and bought nothing.

A single `https://` origin replaces three patterns with a scheme wildcard.

### Why the path cannot be narrowed to `/shorts/*`

It looks like the obvious further reduction and it would break the extension. YouTube is a
single-page app: opening the homepage and clicking a Short changes the URL with
`history.pushState` and never loads a new document. Content scripts are injected on document
load, so a `https://www.youtube.com/shorts/*` match would never fire for anyone who did not
land on a Shorts URL directly. The extension has to be present before the navigation happens.

Worth stating explicitly in the justification, because it is the first thing a reviewer will
ask.

---

## Single purpose

> Skips YouTube Shorts that are playing an AI auto-dubbed audio track instead of the
> creator's original voice, by scrolling to the next Short.

## Permission justifications

**`storage`**

> Stores the user's own settings (skip mode, timing, channel allow-list) and a local count of
> how many Shorts were skipped, so the toolbar badge and options page can show them. Nothing
> is sent anywhere; `chrome.storage.sync` is used only so settings follow the user's own
> Chrome profile.

**Content script on `https://www.youtube.com/*`**

> The extension's entire function is to detect auto-dubbed Shorts and advance the reel, which
> requires running on YouTube Shorts pages. It reads the audio-track metadata in YouTube's own
> player responses to tell a dubbed track from the original, then activates YouTube's existing
> next-video control.
>
> The match cannot be narrowed to the /shorts/ path: YouTube is a single-page app, so
> navigating from any other YouTube page into a Short changes the URL without loading a new
> document, and a path-scoped content script would never be injected. No host_permissions are
> requested, and the extension makes no network requests of its own.

**`world: "MAIN"` content script**

> One content script runs in the page's JavaScript context in order to read the audio-track
> metadata YouTube already fetches for the video being played, which is not reachable from an
> isolated-world script. It observes those responses and does not modify them, inject remote
> code, or alter what YouTube sends or receives.

**Remote code**

> No. All logic ships in the package. The extension loads no external scripts and uses no
> `eval`.

## Data usage disclosures

Tick **nothing** in the data-collection section, and declare:

- Does not collect or transmit personally identifiable information
- Does not collect health, financial, authentication, personal communications, location or
  web-history data
- Does not collect user activity or website content for transmission
- Does not sell or transfer data to third parties
- Does not use or transfer data for purposes unrelated to the single purpose
- Does not use or transfer data to determine creditworthiness or for lending

Everything the extension records (settings, skip counter, recent skip list) stays in
`chrome.storage` on the user's own machine. See [PRIVACY.md](../PRIVACY.md), which can be
published as the privacy policy URL.

## Packaging

Upload a zip containing only what the extension loads:

```
manifest.json
src/
ui/
icons/
```

Leave out `docs/`, `test/`, `assets/` (logo sources) and `.git`. Fewer files means less for a
reviewer to read.

```bash
npm run build:store     # writes dist/store-<version>.zip
```

## Listing copy

**Short description** (132 characters max)

> Scrolls past YouTube Shorts that play an AI auto-dubbed voice instead of the creator's real
> audio.

**Detailed description**

> YouTube automatically dubs many Shorts with an AI voice, and plays that dub by default when
> it matches your interface language. Shorts often provide no audio-track picker, so there is
> no way to switch back.
>
> Shorts Dub Skipper notices when the track being played is a dub and scrolls to the next
> Short, usually before you hear it.
>
> • Reads YouTube's own audio-track data rather than guessing from the video
> • Decides while the Short is still being prefetched, so it skips without a pause
> • Leaves anything it cannot identify alone, instead of skipping on suspicion
> • Keeps an allow-list of channels that are never skipped
> • Optionally skips any Short that merely offers a dub track
>
> No account, no network requests, no data collection. Open source.
