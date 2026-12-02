# Privacy policy

**Shorts Dub Skipper** does not collect, transmit, or sell any data.

Last updated: 2 December 2026

## What it stores

Everything stays in your browser's own extension storage, on your machine:

| Stored | Where | Why |
| --- | --- | --- |
| Your settings — skip mode, timing values, channel allow-list, debug toggle | `chrome.storage.sync` | So the extension behaves as you configured it. `sync` is used only so the settings follow your own browser profile, through your browser's own sync; the author never sees them. |
| A count of Shorts skipped, today and in total | `chrome.storage.local` | The number on the toolbar badge and in the popup. |
| The last 15 skips — video id, channel name, title, audio-track names, timestamp | `chrome.storage.local` | The "Last skips" list in the popup, and to make detection problems diagnosable. Capped at 15 and overwritten as you keep browsing. |

You can erase the counter and the recent list at any time with **Reset counts** in the popup.
Uninstalling the extension removes all of it.

## What it does not do

- No analytics, telemetry, crash reporting or tracking of any kind
- No network requests of its own — it has no server, and requests no host permissions
- Nothing is sent to the author or any third party
- No reading or storing of your YouTube account, history, cookies or credentials
- No advertising, and no sale or transfer of data

## What it reads while you browse

To tell an AI dub from a creator's original audio, the extension reads the audio-track
metadata in the player data YouTube already sends for the Short you are watching — track
names such as "Spanish (US) original", and the tag on the media URL that marks a track as
original or dubbed. It also reads YouTube's on-screen "auto-dubbed" label.

This reading happens entirely inside your browser, as the page runs. The data is used to
decide whether to skip, kept only in memory apart from the short recent-skips list described
above, and never transmitted. The extension observes these responses and does not modify
them.

## Permissions

- **`storage`** — to save the settings and counters above.
- **Access to `https://www.youtube.com`** — the extension only functions on YouTube Shorts
  pages. It requests no other site, and no `host_permissions` at all.

## Source

The extension is open source and the complete code is published, so every claim here can be
checked against it.

## Contact

Please open an issue on the project's GitHub repository.
