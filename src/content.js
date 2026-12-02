/**
 * Shorts Dub Skipper - skip engine (ISOLATED world)
 *
 * Watches which Short is on screen, pairs it with the audio-track summary the
 * interceptor saw, and scrolls to the next one when the short is playing an
 * AI auto-dub.
 */

(() => {
  'use strict';

  const API = typeof chrome !== 'undefined' ? chrome : browser;
  const { DEFAULT_SETTINGS, decide, shouldSkip, isAllowed } = globalThis.YTDS;

  let settings = Object.assign({}, DEFAULT_SETTINGS);

  /** videoId -> summary posted by the interceptor */
  const summaries = new Map();
  /** videoId -> decision, computed as soon as tracks arrive, not on arrival
   *  of the Short itself. YouTube prefetches the next Shorts, so the verdict
   *  for a Short is usually settled before it is ever on screen. */
  const verdicts = new Map();
  /** videoIds we have already acted on, so a re-render doesn't double-skip */
  const handled = new Map();
  /** videoId -> how many times we have tried to skip it, to bound retries
   *  when YouTube bounces the reel back to a Short we just left */
  const attempts = new Map();
  const MAX_SKIP_ATTEMPTS = 3;

  let currentId = null;
  let consecutiveSkips = 0;
  let guardTripped = false;
  let busy = false;
  let lastBadgeScan = 0;

  const log = (...a) => {
    if (settings.debug) console.log('%c[dub-skipper]', 'color:#e83a3a;font-weight:bold', ...a);
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ------------------------------------------------------------------ *
   * Settings
   * ------------------------------------------------------------------ */

  function loadSettings() {
    return new Promise((resolve) => {
      try {
        API.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
          settings = Object.assign({}, DEFAULT_SETTINGS, stored || {});
          resolve(settings);
        });
      } catch (_) {
        resolve(settings);
      }
    });
  }

  try {
    API.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      for (const k in changes) settings[k] = changes[k].newValue;
      // Cached verdicts were computed under the old settings.
      verdicts.clear();
      handled.clear();
      if (changes.enabled && changes.enabled.newValue) {
        guardTripped = false;
        consecutiveSkips = 0;
      }
      log('settings updated', settings);
    });
  } catch (_) {}

  /* ------------------------------------------------------------------ *
   * Stats
   * ------------------------------------------------------------------ */

  function today() {
    return new Date().toISOString().slice(0, 10);
  }

  function recordSkip(summary, decision) {
    try {
      API.storage.local.get({ skippedTotal: 0, skippedToday: 0, day: today(), recent: [] }, (st) => {
        const d = today();
        const next = {
          skippedTotal: (st.skippedTotal || 0) + 1,
          skippedToday: (st.day === d ? st.skippedToday || 0 : 0) + 1,
          day: d,
          recent: [
            {
              videoId: summary.videoId,
              author: summary.author,
              title: (summary.title || '').slice(0, 80),
              reason: decision.reason,
              tracks: (decision.tracks || []).map((t) => ({
                name: t.name,
                id: t.id,
                kind: t.kind,
                isDefault: !!t.isDefault
              })),
              ts: Date.now()
            },
            ...(st.recent || [])
          ].slice(0, 15)
        };
        API.storage.local.set(next);
      });
    } catch (_) {}
  }

  /* ------------------------------------------------------------------ *
   * Messages from the MAIN-world interceptor
   * ------------------------------------------------------------------ */

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.__source !== 'ytds-main') return;

    // The page navigated. React now rather than waiting for the poll.
    if (d.type === 'nav') {
      tick();
      return;
    }

    if (d.type !== 'tracks') return;
    const p = d.payload;
    if (!p || !p.videoId) return;

    const prev = summaries.get(p.videoId);
    // Keep whichever summary carries more information.
    if (!prev || (p.tracks || []).length >= (prev.tracks || []).length || p.selectedKind) {
      summaries.set(p.videoId, Object.assign({}, prev, p));
    }
    if (summaries.size > 400) {
      summaries.delete(summaries.keys().next().value);
    }

    // Decide immediately, so a Short that is still a couple of swipes away
    // already has its verdict waiting when it arrives.
    try {
      const merged = summaries.get(p.videoId);
      const dec = decide(merged, settings);
      if (dec.verdict !== 'unknown') {
        verdicts.set(p.videoId, dec);
        if (verdicts.size > 400) verdicts.delete(verdicts.keys().next().value);
      }
      log('tracks for', p.videoId, dec.verdict, dec.reason, p.tracks);

      // If this is the Short already on screen and we were waiting on it,
      // act without finishing the wait loop.
      if (p.videoId === currentId && dec.verdict === 'dubbed') act(p.videoId);
    } catch (e) {
      log('pre-decide failed', e);
    }
  });

  function probePlayer() {
    try {
      window.postMessage({ __source: 'ytds-content', type: 'probe-player' }, location.origin);
    } catch (_) {}
  }

  /* ------------------------------------------------------------------ *
   * Which Short is on screen
   * ------------------------------------------------------------------ */

  function shortIdFromUrl() {
    const m = /^\/shorts\/([\w-]{6,})/.exec(location.pathname);
    return m ? m[1] : null;
  }


  /* ------------------------------------------------------------------ *
   * Muting while we decide (opt-in)
   * ------------------------------------------------------------------ */

  /** @type {{el:HTMLVideoElement, muted:boolean, paused:boolean}|null} */
  /** video element -> the muted value it had before we touched it */
  const silencedEls = new Map();

  /**
   * Stop the sound coming out, now.
   *
   * Muting only, deliberately: an earlier version also paused the video, but a
   * paused Short shows YouTube's play overlay, which can absorb the first
   * wheel or arrow input as "resume" rather than passing it on as a
   * navigation - making the skip fail intermittently.
   *
   * Every video in the page is muted rather than just the active one, because
   * the element that is actually audible during a reel transition is not
   * always the one that looks active.
   */
  function killAudio(force) {
    if (!force && !settings.muteWhileDeciding) return;
    for (const v of document.querySelectorAll('video')) {
      if (!silencedEls.has(v)) silencedEls.set(v, v.muted);
      try {
        v.muted = true;
      } catch (_) {}
    }
  }

  /**
   * Hand every mute flag back. YouTube recycles video elements between Shorts,
   * so leaving one muted would silence a later Short.
   */
  function unsilence() {
    for (const [v, muted] of silencedEls) {
      try {
        v.muted = muted;
      } catch (_) {}
    }
    silencedEls.clear();
  }

  // Kept as a distinct name for the "we are staying on this Short" case.
  const restoreAudio = unsilence;

  /* ------------------------------------------------------------------ *
   * The on-screen "auto-dubbed" label
   * ------------------------------------------------------------------ *
   * YouTube renders this in the Shorts UI. It is an unambiguous statement
   * that needs no inference from track names, and it is readable
   * synchronously. Neighbouring Shorts sit in the DOM too, so a match only
   * counts when it is actually within the viewport - that is the one on
   * screen.
   */

  const AUTO_DUB_TEXT = /auto[\s-]?dub|automatisch synchronisiert|doblado autom|doublage autom|自動吹き替え|자동 더빙/i;

  function domSaysAutoDubbed() {
    try {
      const scope = document.querySelector('ytd-shorts') || document.body;
      if (!scope) return null;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const text = node.nodeValue;
        if (!text || text.length > 120 || !AUTO_DUB_TEXT.test(text)) continue;
        const el = node.parentElement;
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) continue;
        return text.trim().slice(0, 60);
      }
    } catch (_) {}
    return null;
  }

  /* ------------------------------------------------------------------ *
   * Scrolling to the next Short
   * ------------------------------------------------------------------ */

  /** The player element, by whichever id/tag this build of YouTube uses. */
  function playerEl() {
    return (
      document.querySelector('#shorts-player') ||
      document.querySelector('ytd-shorts [id^="player"]') ||
      document.querySelector('#movie_player') ||
      document.querySelector('ytd-shorts video') ||
      document.querySelector('video')
    );
  }

  /** The element holding the reel, used as an event target. */
  function reelHost() {
    return (
      document.querySelector('ytd-reel-video-renderer[is-active]') ||
      document.querySelector('[is-active][id^="reel"]') ||
      document.querySelector('ytd-shorts') ||
      document.querySelector('#shorts-container') ||
      playerEl()
    );
  }

  /**
   * Find the next/down control without relying on a fixed id. Looks for an
   * explicit id first, then any button whose accessible label reads as
   * "next"/"down" in a handful of languages, scoped to the Shorts subtree so
   * an unrelated carousel arrow can't be clicked by mistake.
   */
  function findNextButton() {
    const direct = document.querySelector(
      '#navigation-button-down button, ytd-button-renderer#navigation-button-down button, ' +
        '[id*="navigation-button-down"] button, button[id*="navigation-button-down"]'
    );
    if (direct && !direct.disabled && direct.offsetParent !== null) return direct;

    const scope =
      document.querySelector('ytd-shorts') ||
      document.querySelector('#shorts-container') ||
      document;

    const NEXT = /next|down|siguiente|abajo|suivant|bas|weiter|runter|nächst|próximo|pr[óo]xima|prossimo|giù|volgende|næste|nästa|seuraava|следующ|вниз|次|下一|下へ|다음|아래|berikutnya|sonraki/i;

    const candidates = Array.from(
      scope.querySelectorAll('button, tp-yt-paper-icon-button, yt-icon-button, [role="button"]')
    ).filter((b) => {
      if (b.disabled || b.offsetParent === null) return false;
      const explicit = (b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
      const text = (b.textContent || '').trim();
      // Only trust visible text when it is short enough to be a real label,
      // so a button wrapping a paragraph that happens to say "next" is ignored.
      const label = explicit || (text.length <= 30 ? text : '');
      return !!label && NEXT.test(label);
    });

    if (!candidates.length) return null;

    // When both up and down exist, the lower one on screen is "next".
    candidates.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    return candidates[candidates.length - 1];
  }

  function clickNextButton() {
    const btn = findNextButton();
    if (!btn) return null;
    btn.click();
    return 'next-button';
  }

  /**
   * Modern Shorts advances the reel on wheel input rather than by scrolling a
   * container, so a synthetic wheel event is the closest thing to what a real
   * scroll does.
   */
  function wheelDown() {
    const target = reelHost();
    if (!target) return null;
    // One event only. Two in a row can be read as two separate scrolls and
    // advance two Shorts.
    target.dispatchEvent(
      new WheelEvent('wheel', {
        deltaY: 120,
        deltaMode: 0,
        bubbles: true,
        cancelable: true,
        composed: true
      })
    );
    return 'wheel';
  }

  /** ArrowDown, but focus the player first: YouTube ignores it otherwise. */
  function focusAndArrow() {
    const p = playerEl();
    try {
      if (p && p.focus) p.focus({ preventScroll: true });
    } catch (_) {}

    const init = {
      key: 'ArrowDown',
      code: 'ArrowDown',
      keyCode: 40,
      which: 40,
      bubbles: true,
      cancelable: true,
      composed: true
    };
    // A single target only: these events bubble, so dispatching to the player
    // and then to its ancestors would deliver the same keypress to YouTube's
    // handler several times and advance several Shorts.
    const target = p || document.querySelector('ytd-shorts') || document.body;
    if (!target) return null;
    target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
    return 'arrow-down';
  }

  /** Whichever ancestor of the player genuinely scrolls, moved directly. */
  function scrollRealContainer() {
    let el = playerEl();
    const scrollers = [];
    while (el && el !== document.documentElement) {
      if (el.scrollHeight > el.clientHeight + 40 && el.clientHeight > 150) scrollers.push(el);
      el = el.parentElement;
    }
    const host = scrollers[0];
    if (!host) return null;
    host.scrollTop += window.innerHeight || host.clientHeight;
    return 'scroll-top';
  }

  /** Last resort: put the next reel element into view. */
  function scrollNextIntoView() {
    const active =
      document.querySelector('ytd-reel-video-renderer[is-active]') ||
      document.querySelector('[is-active][id^="reel"]');
    const next = active && active.nextElementSibling;
    if (!next) return null;
    next.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return 'scroll-into-view';
  }

  /**
   * When everything fails, print what is actually in the page so the selectors
   * can be corrected without a guessing game.
   */
  function logDomReport() {
    try {
      const tags = Array.from(new Set(
        Array.from(document.querySelectorAll('*'))
          .map((e) => e.tagName.toLowerCase())
          .filter((t) => t.includes('shorts') || t.includes('reel'))
      ));
      const navIds = Array.from(document.querySelectorAll('[id*="navigation"]')).map((e) => ({
        tag: e.tagName.toLowerCase(),
        id: e.id,
        visible: e.offsetParent !== null
      }));
      const buttons = Array.from(document.querySelectorAll('button'))
        .filter((b) => b.offsetParent !== null)
        .map((b) => ({
          id: b.id || null,
          aria: b.getAttribute('aria-label'),
          top: Math.round(b.getBoundingClientRect().top)
        }))
        .filter((b) => b.aria)
        .slice(0, 40);
      console.log('%c[dub-skipper] DOM report', 'color:#e83a3a;font-weight:bold', {
        shortsTags: tags,
        navigationIds: navIds,
        labelledButtons: buttons,
        activeRenderer: !!document.querySelector('ytd-reel-video-renderer[is-active]'),
        rendererCount: document.querySelectorAll('ytd-reel-video-renderer').length,
        playerFound: !!playerEl()
      });
    } catch (e) {
      log('DOM report failed', e);
    }
  }

  /**
   * Try each strategy in turn and confirm the Short actually changed.
   * YouTube's Shorts markup shifts over time, so no single selector is
   * trusted; the verification step is what keeps this working.
   */
  /**
   * Strategies in two tiers.
   *
   * Tier 1 asks YouTube to navigate and lets it run its own animation. Tier 2
   * moves the scroll container by hand, which conflicts with that animation:
   * if YouTube is mid-transition and we also shove scrollTop, the reel can
   * snap back to where it started. So tier 2 is only ever used when nothing in
   * tier 1 was even available - never as a follow-up to a tier-1 attempt that
   * fired but was slow.
   */
  const TIER1 = [clickNextButton, wheelDown, focusAndArrow];
  const TIER2 = [scrollRealContainer, scrollNextIntoView];

  async function goToNextShort(fromId) {
    let anyFired = false;

    const attempt = async (fn, patient) => {
      // A previous strategy may have landed just as its wait ran out. Firing
      // another would then advance a second Short, so re-check first.
      if (shortIdFromUrl() !== fromId) {
        log('advanced (late) before', fn.name);
        return 'late';
      }

      let how;
      try {
        how = fn();
      } catch (e) {
        log('strategy threw', fn.name, e);
        return null;
      }
      if (!how) {
        log('strategy unavailable:', fn.name);
        return null;
      }

      anyFired = true;
      // Give a strategy that actually fired room to finish its animation
      // rather than stacking another one on top of it.
      const rounds = patient ? 24 : 14;
      for (let i = 0; i < rounds; i++) {
        await sleep(50);
        if (shortIdFromUrl() !== fromId) {
          log('advanced via', how);
          return how;
        }
      }
      log('strategy did not advance:', how);
      return null;
    };

    for (const fn of TIER1) {
      const how = await attempt(fn, true);
      if (how) return how;
    }

    if (!anyFired) {
      for (const fn of TIER2) {
        const how = await attempt(fn, false);
        if (how) return how;
      }
    } else {
      log('tier-1 strategies fired without advancing; not forcing the scroll');
    }

    logDomReport();
    return null;
  }

  /* ------------------------------------------------------------------ *
   * Toast
   * ------------------------------------------------------------------ */

  let toastEl = null;

  function toast(text, tone) {
    if (!settings.showToast) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'ytds-toast';
      Object.assign(toastEl.style, {
        position: 'fixed',
        zIndex: '99999',
        left: '50%',
        bottom: '84px',
        transform: 'translateX(-50%)',
        padding: '9px 15px',
        borderRadius: '999px',
        font: '500 13px/1.3 Roboto, system-ui, sans-serif',
        color: '#fff',
        background: 'rgba(16,16,18,.92)',
        boxShadow: '0 4px 18px rgba(0,0,0,.45)',
        pointerEvents: 'none',
        opacity: '0',
        transition: 'opacity .18s ease',
        maxWidth: '70vw',
        textAlign: 'center'
      });
      (document.body || document.documentElement).appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.background = tone === 'warn' ? 'rgba(150,40,40,.95)' : 'rgba(16,16,18,.92)';
    toastEl.style.opacity = '1';
    clearTimeout(toastEl.__t);
    toastEl.__t = setTimeout(() => {
      if (toastEl) toastEl.style.opacity = '0';
    }, tone === 'warn' ? 4200 : 1500);
  }

  /* ------------------------------------------------------------------ *
   * Per-short decision
   * ------------------------------------------------------------------ */

  async function evaluate(videoId) {
    if (!settings.enabled || guardTripped) return;
    const prior = handled.get(videoId);
    // A clean Short is finished with.
    if (prior === 'clean') return;
    // A dubbed one is not: landing back on a Short we already skipped means
    // the navigation bounced, and refusing to retry would park the user on the
    // dub. Retry, but only a few times, so we never fight YouTube forever.
    if (prior === 'dubbed' && (attempts.get(videoId) || 0) >= MAX_SKIP_ATTEMPTS) {
      log(videoId, 'giving up after', attempts.get(videoId), 'attempts');
      return;
    }
    if (busy) return;
    busy = true;

    try {
      // --- Fast path 1: the verdict was settled while this Short was still
      // being prefetched, so there is nothing to wait for.
      const known = verdicts.get(videoId);
      if (known && known.verdict === 'dubbed') {
        await performSkip(videoId, summaries.get(videoId) || { videoId }, known, true);
        return;
      }
      if (known && known.verdict === 'clean') {
        restoreAudio();
        consecutiveSkips = 0;
        handled.set(videoId, 'clean');
        return;
      }

      // --- Fast path 2: YouTube says so on screen.
      const badge = domSaysAutoDubbed();
      if (badge) {
        const decision = { verdict: 'dubbed', reason: 'on-screen-label', playing: null, tracks: [] };
        log(videoId, 'dubbed on-screen-label', badge);
        await performSkip(videoId, summaries.get(videoId) || { videoId }, decision, true);
        return;
      }

      // --- Slow path: nothing known yet. Silence it while we find out.
      killAudio(false);

      const deadline = Date.now() + Math.max(300, settings.decisionTimeoutMs);
      let decision = null;
      let summary = null;
      let probed = false;

      while (Date.now() < deadline) {
        if (shortIdFromUrl() !== videoId) return; // user moved on
        summary = summaries.get(videoId);
        if (summary) {
          decision = decide(summary, settings);
          if (decision.verdict !== 'unknown') break;
        }
        // Re-scanning the DOM is heavier than the other checks, so do it at
        // most a few times a second rather than every iteration.
        if (Date.now() - lastBadgeScan > 150) {
          lastBadgeScan = Date.now();
          if (domSaysAutoDubbed()) {
            decision = { verdict: 'dubbed', reason: 'on-screen-label', playing: null, tracks: [] };
            break;
          }
        }
        // Halfway through, ask the live player as a fallback source.
        if (!probed && Date.now() > deadline - settings.decisionTimeoutMs / 2) {
          probed = true;
          probePlayer();
        }
        await sleep(40);
      }

      if (!summary && !decision) {
        probePlayer();
        await sleep(180);
        summary = summaries.get(videoId);
      }
      if (!summary && !decision) {
        log(videoId, 'no track data; leaving alone');
        restoreAudio();
        return;
      }

      decision =
        decision && decision.verdict !== 'unknown' ? decision : decide(summary, settings);
      handled.set(videoId, decision.verdict);
      if (handled.size > 400) handled.delete(handled.keys().next().value);

      log(videoId, decision.verdict, decision.reason, decision.tracks);

      if (summary && isAllowed(summary, settings)) {
        log(videoId, 'channel on allow list');
        restoreAudio();
        consecutiveSkips = 0;
        return;
      }

      if (!shouldSkip(decision, settings)) {
        restoreAudio();
        consecutiveSkips = 0;
        return;
      }

      await performSkip(videoId, summary || { videoId }, decision, false);
    } finally {
      busy = false;
      // A skip changes the URL while this call is still running, so the next
      // Short arrives with ticks suppressed. Hand control straight back so a
      // run of dubbed Shorts chains instead of stopping after the first.
      setTimeout(tick, 0);
    }
  }

  /**
   * Carry out the skip. `immediate` means the verdict was already known when
   * the Short appeared, so the cosmetic delay is pointless - the whole aim is
   * for the Short never to be heard.
   */
  async function performSkip(videoId, summary, decision, immediate) {
    handled.set(videoId, decision.verdict);
    attempts.set(videoId, (attempts.get(videoId) || 0) + 1);
    if (attempts.size > 400) attempts.delete(attempts.keys().next().value);

    if (consecutiveSkips >= settings.maxConsecutiveSkips) {
      guardTripped = true;
      restoreAudio();
      toast(
        `Dub Skipper paused after ${consecutiveSkips} skips in a row. Scroll once to resume.`,
        'warn'
      );
      return;
    }

    // Silence first, scroll second. This is the ordering that matters: muting
    // after the decision is what let a second of dub through.
    killAudio(true);

    if (!immediate && settings.skipDelayMs > 0) await sleep(settings.skipDelayMs);
    if (shortIdFromUrl() !== videoId) return;

    let how = await goToNextShort(videoId);

    // One retry. A Short at the end of a loaded batch can have no next control
    // until YouTube fetches more, and that usually resolves within a moment.
    if (!how && shortIdFromUrl() === videoId) {
      log('retrying skip for', videoId);
      await sleep(400);
      if (shortIdFromUrl() === videoId) how = await goToNextShort(videoId);
      else how = 'late';
    }

    if (how) {
      consecutiveSkips++;
      // Deliberately leave it silenced here; tick() releases the flag once the
      // next Short is up, so nothing is audible during the transition.
      recordSkip(summary, decision);
      watchForBounce(videoId);
      const label = decision.playing && decision.playing.name ? ` (${decision.playing.name})` : '';
      toast(`Skipped auto-dubbed Short${label}`);
    } else {
      restoreAudio();
      toast('Could not scroll to the next Short', 'warn');
      log('all skip strategies failed for', videoId);
    }
  }

  /**
   * After a skip reports success, YouTube can still settle the reel back onto
   * the Short we just left. tick() alone may not catch that: if the bounce
   * happens before the new id was ever committed, the visible id never appears
   * to change. Check explicitly and go again, bounded by MAX_SKIP_ATTEMPTS.
   */
  function watchForBounce(videoId) {
    const check = () => {
      if (guardTripped || !settings.enabled) return;
      if (shortIdFromUrl() !== videoId) return;
      if ((attempts.get(videoId) || 0) >= MAX_SKIP_ATTEMPTS) {
        log(videoId, 'bounced back, attempts exhausted; leaving it');
        unsilence();
        return;
      }
      log('bounced back to', videoId, '- skipping again');
      currentId = videoId;
      evaluate(videoId);
    };
    setTimeout(check, 700);
    setTimeout(check, 1600);
  }

  /** Re-entry point used when a verdict lands for the Short already on screen. */
  function act(videoId) {
    if (busy || guardTripped) return;
    if (handled.get(videoId) === 'dubbed') return;
    if (shortIdFromUrl() !== videoId) return;
    evaluate(videoId);
  }

  /* ------------------------------------------------------------------ *
   * Watching for the Short to change
   * ------------------------------------------------------------------ */

  function tick() {
    const id = shortIdFromUrl();
    if (id === currentId) return;

    // Do NOT commit currentId while an evaluation is in flight. The previous
    // Short's skip is what changed the URL, so this fires mid-skip; claiming
    // the new id here and then bailing out on `busy` would mark it as seen
    // without ever evaluating it, and no later tick would pick it up. That is
    // what made back-to-back dubbed Shorts stop after the first one.
    if (busy) return;

    currentId = id;

    // Keep the sound off if the incoming Short is already known to be a dub,
    // so a run of dubbed Shorts stays silent instead of blipping between each.
    const known = id ? verdicts.get(id) : null;
    if (!(known && known.verdict === 'dubbed')) unsilence();

    if (!id) return;
    log('now on', id);
    evaluate(id);
  }

  // The interceptor's history hook is the fast signal; this poll is the
  // backstop, since YouTube's own events fire inconsistently between the SPA
  // router and reel scrolling. Checking a regex against the path is cheap.
  setInterval(tick, 60);
  for (const evt of ['yt-navigate-finish', 'yt-page-data-updated', 'popstate', 'hashchange']) {
    window.addEventListener(evt, () => setTimeout(tick, 60), true);
  }

  // Any deliberate input from the user clears the runaway guard.
  const resumeGuard = () => {
    if (guardTripped) {
      guardTripped = false;
      consecutiveSkips = 0;
      log('guard reset by user input');
    }
  };
  window.addEventListener('wheel', resumeGuard, { passive: true });
  window.addEventListener('keydown', resumeGuard, true);
  window.addEventListener('touchstart', resumeGuard, { passive: true });

  loadSettings().then(() => {
    log('ready', settings);
    tick();
  });
})();
