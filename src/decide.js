/**
 * Shorts Dub Skipper - verdict logic (shared, side-effect free)
 *
 * Kept apart from the DOM code so it can be unit-tested against real
 * player-response fixtures. Loaded as a plain script before content.js, and
 * also required directly by test/decide.test.js.
 */

(function (root) {
  'use strict';

  const DEFAULT_SETTINGS = {
    enabled: true,

    // 'playing-dub' : skip only when the track the player will actually play
    //                 is a dub (the usual case: you hear a robot voice).
    // 'any-dub'     : skip any short that merely offers an auto-dub track,
    //                 even if you'd be getting the original audio.
    mode: 'playing-dub',

    // Treat an undecidable short as dubbed. Off by default: false positives
    // are worse than the occasional dub that slips through.
    skipUnknown: false,

    // Ignore the weak track-id-suffix heuristic (es-US.4 vs en-US.10).
    ignoreLowConfidence: true,

    // How long to wait for the player response before giving up on a short.
    decisionTimeoutMs: 1500,

    // Pause before scrolling, for Shorts whose verdict had to be waited for.
    // Skipped entirely when the verdict was already known on arrival, where
    // the point is that the Short is never heard at all.
    skipDelayMs: 0,

    // Silence a Short while its verdict is still unknown, so no dub audio
    // bursts through. On by default: the mute flag is restored afterwards and
    // released when YouTube recycles the element.
    muteWhileDeciding: true,

    showToast: true,

    // Runaway guard. If this many shorts get skipped back to back, stop and
    // say so rather than scrolling through the whole feed unattended.
    maxConsecutiveSkips: 15,

    // Channel ids or handles/names never skipped, one per line in options.
    allowChannels: [],

    debug: false
  };

  function result(verdict, reason, playing, tracks) {
    return { verdict, reason, playing: playing || null, tracks: tracks || [] };
  }

  /**
   * @param {object} summary  as posted by the interceptor
   * @param {object} settings merged settings
   * @returns {{verdict:'dubbed'|'clean'|'unknown', reason:string, playing:object|null, tracks:Array}}
   */
  function decide(summary, settings) {
    const s = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    const all = (summary && summary.tracks) || [];

    // Audio-description tracks are never what is being complained about.
    const tracks = all.filter((t) => t.kind !== 'descriptive');

    // Optionally discard guesses that rest only on the id-suffix pattern.
    const graded = tracks.map((t) => {
      if (s.ignoreLowConfidence && t.confidence === 'low') {
        return Object.assign({}, t, { kind: 'unknown', confidence: 'none' });
      }
      return t;
    });

    // No audioTrack annotations at all => the video has one audio track, so
    // there is no dub in play.
    if (graded.length === 0) {
      return result('clean', 'single-audio-track', null, all);
    }

    // A live probe of the player tells us the track actually selected, which
    // beats audioIsDefault when the user has switched tracks by hand.
    if (summary.selectedKind === 'dubbed') {
      return result('dubbed', 'player-reports-dub', null, all);
    }
    if (summary.selectedKind === 'original' && s.mode === 'playing-dub') {
      return result('clean', 'player-reports-original', null, all);
    }

    const dubs = graded.filter((t) => t.kind === 'dubbed');
    const originals = graded.filter((t) => t.kind === 'original');

    if (s.mode === 'any-dub') {
      if (dubs.length) {
        return result('dubbed', 'offers-dub-track', dubs[0], all);
      }
      // By the same elimination: a confident original sitting alongside other
      // tracks means those others are dubs, even if none of them says so.
      const confidentOriginal = originals.find(
        (t) => t.confidence === 'high' || t.confidence === 'medium'
      );
      if (confidentOriginal && graded.length > 1) {
        return result('dubbed', 'tracks-beside-the-original', confidentOriginal, all);
      }
      if (graded.length > 1 && originals.length) {
        // Several tracks, none identifiable as an auto-dub: most likely real
        // multi-language audio the creator uploaded. Not what we skip.
        return result('clean', 'multi-track-no-dub', null, all);
      }
      return graded.every((t) => t.kind === 'unknown')
        ? result('unknown', 'tracks-unclassified', null, all)
        : result('clean', 'no-dub-track', null, all);
    }

    // mode: playing-dub
    const playing = graded.find((t) => t.isDefault) || null;

    if (playing) {
      if (playing.kind === 'dubbed') {
        return result('dubbed', 'default-track-is-dub', playing, all);
      }
      if (playing.kind === 'original') {
        return result('clean', 'default-track-is-original', playing, all);
      }

      // The default track carries no usable marker of its own. YouTube names
      // dubs plainly ("English (US)") and annotates only the original
      // ("Spanish (US) original"), and marks exactly one track as the
      // original. So when some *other* track is confidently the original, the
      // one being played is a dub by elimination.
      //
      // This is what the acont tag would have told us, derived instead from
      // the set of tracks, and it needs no guessing from id suffixes. Real
      // Shorts frequently arrive with no acont at all, which makes this the
      // main path rather than a fallback.
      const originalElsewhere = graded.find(
        (t) =>
          t.kind === 'original' &&
          t.id !== playing.id &&
          (t.confidence === 'high' || t.confidence === 'medium')
      );
      if (originalElsewhere) {
        return result('dubbed', 'not-the-original-track', playing, all);
      }

      return result('unknown', 'default-track-unclassified', playing, all);
    }

    // Nothing flagged as default: single annotated track is the de-facto one.
    if (graded.length === 1) {
      const only = graded[0];
      if (only.kind === 'dubbed') return result('dubbed', 'only-track-is-dub', only, all);
      if (only.kind === 'original') return result('clean', 'only-track-is-original', only, all);
      return result('unknown', 'only-track-unclassified', only, all);
    }

    return result('unknown', 'no-default-track', null, all);
  }

  /** Should this short be skipped, given the verdict and settings? */
  function shouldSkip(decision, settings) {
    const s = Object.assign({}, DEFAULT_SETTINGS, settings || {});
    if (decision.verdict === 'dubbed') return true;
    if (decision.verdict === 'unknown' && s.skipUnknown) return true;
    return false;
  }

  /** Is this channel on the never-skip list? */
  function isAllowed(summary, settings) {
    const list = (settings && settings.allowChannels) || [];
    if (!list.length) return false;
    const needles = [summary.channelId, summary.author]
      .filter(Boolean)
      .map((x) => String(x).trim().toLowerCase());
    return list.some((entry) => {
      const e = String(entry || '').trim().toLowerCase().replace(/^@/, '');
      if (!e) return false;
      return needles.some((n) => n === e || n.replace(/^@/, '') === e || n.includes(e));
    });
  }

  const api = { DEFAULT_SETTINGS, decide, shouldSkip, isAllowed };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.YTDS = Object.assign(root.YTDS || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
