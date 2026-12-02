/**
 * Shorts Dub Skipper - player response interceptor (MAIN world)
 *
 * Runs in the page's own JS context so it can see YouTube's InnerTube traffic.
 * Its only job: whenever a player response goes past, work out which audio
 * tracks the video has and which one the player is about to play, then hand
 * that to the content script via window.postMessage.
 *
 * It never modifies a response. Detection only.
 *
 * Where the signal comes from:
 *   streamingData.adaptiveFormats[].audioTrack = { id, displayName, audioIsDefault }
 *   and the format URL carries  xtags=acont=original:lang=en   (original)
 *                         or    xtags=acont=dubbed:lang=xx     (a dub)
 * `acont` is the trustworthy one: unlike displayName it is not localised, and
 * unlike `audioIsDefault` it does not depend on the request's interface
 * language. There is no `isAutoDubbed` field in real responses, so anything
 * keying off that silently never fires.
 */

(() => {
  'use strict';

  const CHANNEL = 'ytds-main';
  const MAX_WALK_DEPTH = 8;

  // Endpoints whose responses can carry a player response.
  const INTERESTING = /\/youtubei\/v1\/(player|reel\/reel_item_watch|next)/;

  // Videos already reported, so we don't spam the same payload repeatedly.
  const reported = new Set();

  /* ------------------------------------------------------------------ *
   * Track classification
   * ------------------------------------------------------------------ */

  // Reliable: the xtags query param on the media URL. It shows up raw
  // (acont=dubbed), percent-encoded (acont%3Ddubbed), and double-encoded
  // (acont%253Ddubbed) when the URL is nested inside signatureCipher.
  const ACONT_RE = /acont(?:=|%3D|%253D)(original|dubbed-auto|dubbed|descriptive)/i;

  function safeDecode(s) {
    try {
      return decodeURIComponent(s);
    } catch (_) {
      return s;
    }
  }

  function kindFromUrl(fmt) {
    const hay = fmt.url || fmt.signatureCipher || fmt.cipher || '';
    if (!hay) return null;

    let m = ACONT_RE.exec(hay);
    if (!m) m = ACONT_RE.exec(safeDecode(hay));
    if (!m) return null;

    const v = m[1].toLowerCase();
    if (v === 'original') return 'original';
    if (v === 'descriptive') return 'descriptive';
    return 'dubbed';
  }

  // Fallback: the human-readable track name. Localised, hence only a fallback.
  // "English (US) original", "English (US) - auto-dubbed", "Deutsch (Original)"...
  const ORIGINAL_WORDS = /\b(original|originale|originaali|oryginal|оригинал|оригінал|원본|オリジナル|原始|原版|asli|aslina|izvirni|ursprunglich|ursprünglich|eredeti|αρχικ)/i;
  const DUB_WORDS = /\b(auto-?dub|dubbed|dublado|doblado|doblaje|dublaj|dublat|dubbing|synchronisiert|sincronizado|nachsynchron|дубляж|озвучк|дубл|吹き替え|配音|더빙|sulih)/i;
  const DESCRIPTIVE_WORDS = /\b(descriptive|audio description|audiodescription|descripcion|descrição)/i;

  function kindFromName(name) {
    if (!name) return null;
    if (DESCRIPTIVE_WORDS.test(name)) return 'descriptive';
    if (DUB_WORDS.test(name)) return 'dubbed';
    if (ORIGINAL_WORDS.test(name)) return 'original';
    return null;
  }

  // Last-resort hint from the track id suffix (e.g. es-US.4 original vs
  // en-US.10 dub). Observed, not documented, so it only ever produces a
  // low-confidence guess that the content script can be told to ignore.
  function kindFromId(id) {
    if (!id) return null;
    const m = /\.(\d+)$/.exec(id);
    if (!m) return null;
    const n = Number(m[1]);
    if (n === 4) return 'original';
    if (n >= 8) return 'dubbed';
    return null;
  }

  /* ------------------------------------------------------------------ *
   * Player response -> track summary
   * ------------------------------------------------------------------ */

  function summarise(pr) {
    const details = pr.videoDetails || {};
    const videoId = details.videoId;
    // YouTube ids are 11 characters. Anything shorter came from an object that
    // merely resembles a player response, so don't report it.
    if (!videoId || typeof videoId !== 'string' || videoId.length < 8) return null;

    const sd = pr.streamingData || {};
    const formats = []
      .concat(sd.adaptiveFormats || [])
      .concat(sd.formats || []);

    /** @type {Map<string, {id:string,name:string,isDefault:boolean,kind:string,confidence:string}>} */
    const tracks = new Map();

    for (const fmt of formats) {
      const at = fmt && fmt.audioTrack;
      if (!at) continue;
      const key = at.id || at.displayName;
      if (!key) continue;

      let t = tracks.get(key);
      if (!t) {
        t = {
          id: at.id || '',
          name: at.displayName || '',
          isDefault: false,
          kind: 'unknown',
          confidence: 'none'
        };
        tracks.set(key, t);
      }
      if (at.audioIsDefault) t.isDefault = true;

      // Prefer the strongest available evidence.
      if (t.confidence !== 'high') {
        const byUrl = kindFromUrl(fmt);
        if (byUrl) {
          t.kind = byUrl;
          t.confidence = 'high';
        } else if (t.confidence === 'none') {
          const byName = kindFromName(t.name);
          if (byName) {
            t.kind = byName;
            t.confidence = 'medium';
          } else {
            const byId = kindFromId(t.id);
            if (byId) {
              t.kind = byId;
              t.confidence = 'low';
            }
          }
        }
      }
    }

    // A video with no audioTrack annotations at all has a single audio track,
    // i.e. nothing was dubbed. Report it so the content script stops waiting.
    return {
      videoId,
      author: details.author || '',
      channelId: details.channelId || '',
      title: details.title || '',
      isShort: true, // the content script decides from the URL; kept for clarity
      tracks: Array.from(tracks.values())
    };
  }

  function post(summary) {
    try {
      window.postMessage({ __source: CHANNEL, type: 'tracks', payload: summary }, location.origin);
    } catch (_) {
      /* ignore */
    }
  }

  function handleParsed(root) {
    for (const pr of findPlayerResponses(root)) {
      const summary = summarise(pr);
      if (!summary) continue;
      // Dedupe identical readings, but let a better-classified payload for the
      // same video through: a first response may lack the URLs that carry the
      // acont tag, and a later one can upgrade the verdict.
      const sig =
        summary.videoId +
        ':' +
        summary.tracks
          .map((t) => t.id + '|' + t.kind + '|' + t.confidence + '|' + (t.isDefault ? 1 : 0))
          .join(',');
      if (reported.has(sig)) continue;
      reported.add(sig);
      if (reported.size > 600) reported.clear();
      post(summary);
    }
  }

  /**
   * Player responses turn up in several shapes: the top level of /player,
   * nested under a reel watch endpoint, and occasionally as a JSON *string*
   * in a `playerResponse` field. Walk for anything that looks like one.
   */
  function* findPlayerResponses(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > MAX_WALK_DEPTH) return;

    if (node.streamingData && (node.videoDetails || node.playabilityStatus)) {
      yield node;
      // A player response does not nest another one; stop descending here.
      return;
    }

    if (Array.isArray(node)) {
      for (const item of node) yield* findPlayerResponses(item, depth + 1);
      return;
    }

    for (const key in node) {
      const val = node[key];
      if (val && typeof val === 'object') {
        yield* findPlayerResponses(val, depth + 1);
      } else if (
        typeof val === 'string' &&
        val.length > 200 &&
        val.charCodeAt(0) === 123 /* { */ &&
        /player|reel/i.test(key)
      ) {
        let parsed;
        try {
          parsed = JSON.parse(val);
        } catch (_) {
          continue;
        }
        yield* findPlayerResponses(parsed, depth + 1);
      }
    }
  }

  function safeHandle(text) {
    if (!text || typeof text !== 'string') return;
    // Cheap pre-filter: skip bodies that cannot contain what we need.
    if (text.indexOf('adaptiveFormats') === -1 && text.indexOf('audioTrack') === -1) return;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (_) {
      return;
    }
    try {
      handleParsed(parsed);
    } catch (_) {
      /* never let detection break the page */
    }
  }

  /* ------------------------------------------------------------------ *
   * fetch()
   * ------------------------------------------------------------------ */

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const result = origFetch.apply(this, args);
      try {
        let url = '';
        const first = args[0];
        if (typeof first === 'string') url = first;
        else if (first && typeof first.url === 'string') url = first.url;
        else if (first instanceof URL) url = first.href;

        if (INTERESTING.test(url)) {
          return result.then((res) => {
            try {
              res.clone().text().then(safeHandle, () => {});
            } catch (_) {
              /* body already consumed elsewhere; ignore */
            }
            return res;
          });
        }
      } catch (_) {
        /* fall through to the untouched promise */
      }
      return result;
    };
    // Keep the patch inconspicuous to code that inspects it.
    try {
      Object.defineProperty(window.fetch, 'name', { value: 'fetch' });
      window.fetch.toString = () => origFetch.toString();
    } catch (_) {}
  }

  /* ------------------------------------------------------------------ *
   * XMLHttpRequest
   * ------------------------------------------------------------------ */

  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const origOpen = XHR.prototype.open;
    const origSend = XHR.prototype.send;

    XHR.prototype.open = function (method, url, ...rest) {
      try {
        this.__ytdsUrl = typeof url === 'string' ? url : String(url || '');
      } catch (_) {}
      return origOpen.call(this, method, url, ...rest);
    };

    XHR.prototype.send = function (...args) {
      try {
        if (this.__ytdsUrl && INTERESTING.test(this.__ytdsUrl)) {
          this.addEventListener('load', () => {
            try {
              const t = this.responseType;
              if (t === '' || t === 'text') safeHandle(this.responseText);
              else if (t === 'json' && this.response) handleParsed(this.response);
            } catch (_) {}
          });
        }
      } catch (_) {}
      return origSend.apply(this, args);
    };
  }

  /* ------------------------------------------------------------------ *
   * The player response embedded in the initial HTML
   * ------------------------------------------------------------------ */

  function sweepInitial() {
    try {
      if (window.ytInitialPlayerResponse) handleParsed(window.ytInitialPlayerResponse);
    } catch (_) {}
    try {
      if (window.ytInitialData) handleParsed(window.ytInitialData);
    } catch (_) {}
  }

  document.addEventListener('DOMContentLoaded', sweepInitial, { once: true });
  window.addEventListener('load', sweepInitial, { once: true });
  setTimeout(sweepInitial, 0);
  setTimeout(sweepInitial, 1200);

  /* ------------------------------------------------------------------ *
   * Fast navigation signal
   * ------------------------------------------------------------------ *
   * The content script runs in an isolated world and cannot observe the
   * page's own history calls, so it would otherwise only learn about a new
   * Short from a timer. Patching history here and forwarding the event lets it
   * react the moment YouTube swaps the URL, which is what keeps dubbed audio
   * from being audible.
   */

  function fireNav(why) {
    try {
      window.postMessage(
        { __source: CHANNEL, type: 'nav', path: location.pathname, why },
        location.origin
      );
    } catch (_) {}
  }

  for (const method of ['pushState', 'replaceState']) {
    try {
      const orig = history[method];
      if (typeof orig !== 'function') continue;
      history[method] = function (...args) {
        const ret = orig.apply(this, args);
        fireNav(method);
        return ret;
      };
    } catch (_) {}
  }

  window.addEventListener('popstate', () => fireNav('popstate'));
  try {
    if (window.navigation && typeof window.navigation.addEventListener === 'function') {
      window.navigation.addEventListener('navigatesuccess', () => fireNav('navigatesuccess'));
    }
  } catch (_) {}

  /* ------------------------------------------------------------------ *
   * Live player fallback
   * ------------------------------------------------------------------ *
   * If interception missed a short (cached response, an endpoint shape we
   * don't match), ask the live player object directly. The content script
   * requests this only when it would otherwise have to give up.
   */

  function playerSummary() {
    const el =
      document.querySelector('#shorts-player') ||
      document.querySelector('ytd-player #movie_player') ||
      document.querySelector('#movie_player');
    if (!el || typeof el.getPlayerResponse !== 'function') return null;
    let pr;
    try {
      pr = el.getPlayerResponse();
    } catch (_) {
      return null;
    }
    if (!pr) return null;
    const summary = summarise(pr);
    if (!summary) return null;

    // The player knows which track is actually selected right now, which is
    // better than audioIsDefault when the user has switched manually.
    try {
      if (typeof el.getAudioTrack === 'function') {
        const cur = el.getAudioTrack();
        const info = cur && typeof cur.getLanguageInfo === 'function' ? cur.getLanguageInfo() : null;
        const name = (info && (info.name || info.displayName)) || (cur && cur.name) || '';
        if (name) {
          summary.selectedName = String(name);
          const k = kindFromName(String(name));
          if (k) summary.selectedKind = k;
        }
      }
    } catch (_) {}

    return summary;
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__source !== 'ytds-content' || d.type !== 'probe-player') return;
    const summary = playerSummary();
    if (summary) post(summary);
  });
})();
