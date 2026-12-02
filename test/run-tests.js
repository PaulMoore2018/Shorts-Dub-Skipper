/**
 * Shorts Dub Skipper - test suite (no dependencies: `node test/run-tests.js`)
 *
 * Covers both halves of the risky path:
 *   1. interceptor.js pulling audio tracks out of realistic InnerTube
 *      payloads, including the nested/stringified reel shape.
 *   2. decide.js turning those tracks into a skip / keep verdict.
 *
 * The decide tests are fed summaries produced by the real interceptor rather
 * than hand-written ones, so a change to either half shows up here.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');

let passed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  ok   ' + name);
  } catch (err) {
    failures.push({ name, err });
    console.log('  FAIL ' + name + '\n       ' + err.message);
  }
}

const clone = (o) => JSON.parse(JSON.stringify(o));
const withSettings = (over) => Object.assign({}, DEFAULT_SETTINGS, over);

/* ------------------------------------------------------------------ *
 * Harness: interceptor.js inside a stubbed page context
 * ------------------------------------------------------------------ */

function makeInterceptor() {
  const posted = [];
  let nextBody = '{}';
  const messageListeners = [];

  const windowStub = {
    addEventListener: (type, fn) => {
      if (type === 'message') messageListeners.push(fn);
    },
    postMessage: (data) => posted.push(data),
    // The original fetch the patch will wrap and call through to.
    fetch: async () => ({ clone: () => ({ text: async () => nextBody }) }),
    XMLHttpRequest: function () {}
  };
  windowStub.XMLHttpRequest.prototype = { open() {}, send() {}, addEventListener() {} };
  windowStub.window = windowStub;

  const sandbox = {
    window: windowStub,
    document: { addEventListener: () => {}, querySelector: () => null },
    location: { origin: 'https://www.youtube.com', pathname: '/shorts/abc' },
    setTimeout: () => 0,
    console,
    JSON,
    URL,
    Promise
  };
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'interceptor.js'), 'utf8'), sandbox, {
    filename: 'interceptor.js'
  });

  /** Push a payload through the patched fetch; return the posted summaries. */
  async function feed(payload, url = 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false') {
    posted.length = 0;
    nextBody = typeof payload === 'string' ? payload : JSON.stringify(payload);
    await windowStub.fetch(url); // patched by the interceptor at load time
    for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
    return posted.filter((m) => m && m.type === 'tracks').map((m) => m.payload);
  }

  return { feed };
}

/* ------------------------------------------------------------------ *
 * Fixtures modelled on real /youtubei/v1/player responses
 * ------------------------------------------------------------------ */

const DUB_URL =
  'https://rr3---sn-x.googlevideo.com/videoplayback?expire=1800000000&itag=140' +
  '&xtags=acont%3Ddubbed%3Alang%3Den&mime=audio%2Fmp4';
const ORIG_URL =
  'https://rr3---sn-x.googlevideo.com/videoplayback?expire=1800000000&itag=140' +
  '&xtags=acont%3Doriginal%3Alang%3Des&mime=audio%2Fmp4';
const DESC_URL =
  'https://rr3---sn-x.googlevideo.com/videoplayback?itag=140&xtags=acont%3Ddescriptive%3Alang%3Den';

let seq = 0;
function playerResponse(audioFormats, videoId) {
  return {
    playabilityStatus: { status: 'OK' },
    videoDetails: {
      videoId: videoId || 'vid' + ++seq,
      title: 'A test Short',
      author: 'Test Creator',
      channelId: 'UCtestchannelid00000000'
    },
    streamingData: {
      expiresInSeconds: '21540',
      adaptiveFormats: [
        { itag: 137, url: 'https://x.googlevideo.com/videoplayback?itag=137', mimeType: 'video/mp4' },
        ...audioFormats
      ]
    }
  };
}

const FIXTURES = {
  // The common complaint: YouTube picked the English AI dub as default.
  dubDefault: playerResponse(
    [
      {
        itag: 140,
        url: DUB_URL,
        mimeType: 'audio/mp4',
        audioTrack: { id: 'en-US.10', displayName: 'English (US)', audioIsDefault: true }
      },
      {
        itag: 140,
        url: ORIG_URL,
        mimeType: 'audio/mp4',
        audioTrack: { id: 'es-US.4', displayName: 'Spanish (US) original', audioIsDefault: false }
      }
    ],
    'dubDefault1'
  ),

  // A dub exists but the original is what will play.
  originalDefault: playerResponse(
    [
      {
        itag: 140,
        url: DUB_URL,
        audioTrack: { id: 'en-US.10', displayName: 'English (US)', audioIsDefault: false }
      },
      {
        itag: 140,
        url: ORIG_URL,
        audioTrack: { id: 'es-US.4', displayName: 'Spanish (US) original', audioIsDefault: true }
      }
    ],
    'origDefault1'
  ),

  // Ordinary Short: one audio track, no annotations at all.
  singleTrack: playerResponse(
    [{ itag: 140, url: 'https://x.googlevideo.com/videoplayback?itag=140', mimeType: 'audio/mp4' }],
    'single0001'
  ),

  // No URLs yet (deciphered later), so the name is the only evidence.
  namesOnly: playerResponse(
    [
      { itag: 140, audioTrack: { id: 'en-US.10', displayName: 'English (US) - auto-dubbed', audioIsDefault: true } },
      { itag: 140, audioTrack: { id: 'hi.4', displayName: 'Hindi original', audioIsDefault: false } }
    ],
    'namesOnly1'
  ),

  // Regression: the real shape observed on youtube.com/shorts/Laznxhm2I1U.
  // No url/signatureCipher at all, so no acont; the playing dub is named
  // plainly and only the original carries an annotation. Must be skipped.
  plainDubName: playerResponse(
    [
      { itag: 140, audioTrack: { id: 'en-US.10', displayName: 'English (US)', audioIsDefault: true } },
      { itag: 140, audioTrack: { id: 'es-US.4', displayName: 'Spanish (US) original', audioIsDefault: false } }
    ],
    'Laznxhm2I1U'
  ),

  // The mirror image: the annotated original is the one playing, with a
  // plainly-named dub alongside. Must NOT be skipped.
  plainDubNotPlaying: playerResponse(
    [
      { itag: 140, audioTrack: { id: 'en-US.10', displayName: 'English (US)', audioIsDefault: false } },
      { itag: 140, audioTrack: { id: 'es-US.4', displayName: 'Spanish (US) original', audioIsDefault: true } }
    ],
    'mirrorcase1'
  ),

  // Genuine multi-language audio: nothing marked original, nothing marked a
  // dub. Must stay undecided rather than being skipped on suspicion.
  multiLangNoMarkers: playerResponse(
    [
      { itag: 140, audioTrack: { id: 'en-US.10', displayName: 'English (US)', audioIsDefault: true } },
      { itag: 140, audioTrack: { id: 'fr-FR.10', displayName: 'French (France)', audioIsDefault: false } }
    ],
    'multilang01'
  ),

  // Neither URL nor name: only the undocumented id-suffix pattern.
  idsOnly: playerResponse(
    [
      { itag: 140, audioTrack: { id: 'en-US.10', audioIsDefault: true } },
      { itag: 140, audioTrack: { id: 'es-US.4', audioIsDefault: false } }
    ],
    'idsOnly001'
  ),

  // Original playing, plus an audio-description track.
  withDescriptive: playerResponse(
    [
      { itag: 140, url: ORIG_URL, audioTrack: { id: 'en-US.4', displayName: 'English (US) original', audioIsDefault: true } },
      { itag: 140, url: DESC_URL, audioTrack: { id: 'en-US.8', displayName: 'English descriptive', audioIsDefault: false } }
    ],
    'descript01'
  ),

  // German UI: the names are translated.
  localised: playerResponse(
    [
      { itag: 140, audioTrack: { id: 'de.10', displayName: 'Deutsch (synchronisiert)', audioIsDefault: true } },
      { itag: 140, audioTrack: { id: 'en.4', displayName: 'Englisch (Original)', audioIsDefault: false } }
    ],
    'localised1'
  ),

  // URLs arrive inside signatureCipher instead of url.
  cipherOnly: playerResponse(
    [
      {
        itag: 140,
        signatureCipher: 's=abc&sp=sig&url=' + encodeURIComponent(DUB_URL),
        audioTrack: { id: 'en-US.10', displayName: 'English (US)', audioIsDefault: true }
      },
      {
        itag: 140,
        signatureCipher: 's=def&sp=sig&url=' + encodeURIComponent(ORIG_URL),
        audioTrack: { id: 'ja.4', displayName: 'Japanese original', audioIsDefault: false }
      }
    ],
    'cipher0001'
  )
};

const YTDS = require(path.join(ROOT, 'src', 'decide.js'));
const { decide, shouldSkip, isAllowed, DEFAULT_SETTINGS } = YTDS;

/* ------------------------------------------------------------------ *
 * Run
 * ------------------------------------------------------------------ */

(async () => {
  const net = makeInterceptor();

  // Summaries straight from the real interceptor.
  const S = {};
  for (const [name, pr] of Object.entries(FIXTURES)) {
    const out = await net.feed(pr);
    S[name] = out[0] || null;
  }

  console.log('\ninterceptor: extracting tracks');

  test('reports a summary with the video details', () => {
    assert.ok(S.dubDefault, 'no summary posted');
    assert.strictEqual(S.dubDefault.videoId, 'dubDefault1');
    assert.strictEqual(S.dubDefault.author, 'Test Creator');
    assert.strictEqual(S.dubDefault.channelId, 'UCtestchannelid00000000');
  });

  test('finds both audio tracks and ignores the video-only format', () => {
    assert.strictEqual(S.dubDefault.tracks.length, 2);
  });

  test('classifies from the acont xtag with high confidence', () => {
    const en = S.dubDefault.tracks.find((t) => t.id === 'en-US.10');
    const es = S.dubDefault.tracks.find((t) => t.id === 'es-US.4');
    assert.strictEqual(en.kind, 'dubbed');
    assert.strictEqual(en.confidence, 'high');
    assert.strictEqual(en.isDefault, true);
    assert.strictEqual(es.kind, 'original');
    assert.strictEqual(es.confidence, 'high');
    assert.strictEqual(es.isDefault, false);
  });

  test('reads the xtag out of signatureCipher too', () => {
    const en = S.cipherOnly.tracks.find((t) => t.id === 'en-US.10');
    assert.strictEqual(en.kind, 'dubbed');
    assert.strictEqual(en.confidence, 'high');
  });

  test('a Short with no audioTrack annotations reports zero tracks', () => {
    assert.ok(S.singleTrack);
    assert.strictEqual(S.singleTrack.tracks.length, 0);
  });

  test('name-only payloads classify at medium confidence', () => {
    const t = S.namesOnly.tracks.find((x) => x.id === 'en-US.10');
    assert.strictEqual(t.kind, 'dubbed');
    assert.strictEqual(t.confidence, 'medium');
  });

  test('id-only payloads classify at low confidence', () => {
    const t = S.idsOnly.tracks.find((x) => x.id === 'en-US.10');
    assert.strictEqual(t.kind, 'dubbed');
    assert.strictEqual(t.confidence, 'low');
  });

  const nested = await net.feed(
    {
      frameworkUpdates: {},
      playerResponse: JSON.stringify(
        playerResponse(
          [
            { itag: 140, url: DUB_URL, audioTrack: { id: 'en-US.10', displayName: 'English (US)', audioIsDefault: true } },
            { itag: 140, url: ORIG_URL, audioTrack: { id: 'pt.4', displayName: 'Portuguese original', audioIsDefault: false } }
          ],
          'reelnested'
        )
      )
    },
    'https://www.youtube.com/youtubei/v1/reel/reel_item_watch?prettyPrint=false'
  );
  test('digs a stringified player response out of the reel endpoint', () => {
    assert.strictEqual(nested.length, 1);
    assert.strictEqual(nested[0].videoId, 'reelnested');
    assert.strictEqual(nested[0].tracks.length, 2);
  });

  const ignored = await net.feed(FIXTURES.dubDefault, 'https://www.youtube.com/youtubei/v1/guide');
  test('ignores endpoints that cannot carry a player response', () => {
    assert.strictEqual(ignored.length, 0);
  });

  const malformed = await net.feed('{"adaptiveFormats": not json', 'https://www.youtube.com/youtubei/v1/player');
  test('survives a malformed body without throwing', () => {
    assert.strictEqual(malformed.length, 0);
  });

  const dupe = await net.feed(FIXTURES.dubDefault);
  test('does not re-report a payload it already handled', () => {
    assert.strictEqual(dupe.length, 0);
  });

  console.log('\ndecide: verdicts');

  test('default track is a dub -> skip', () => {
    const d = decide(S.dubDefault, DEFAULT_SETTINGS);
    assert.strictEqual(d.verdict, 'dubbed');
    assert.strictEqual(d.reason, 'default-track-is-dub');
    assert.strictEqual(shouldSkip(d, DEFAULT_SETTINGS), true);
  });

  test('default track is the original -> keep, though a dub exists', () => {
    const d = decide(S.originalDefault, DEFAULT_SETTINGS);
    assert.strictEqual(d.verdict, 'clean');
    assert.strictEqual(d.reason, 'default-track-is-original');
    assert.strictEqual(shouldSkip(d, DEFAULT_SETTINGS), false);
  });

  test('single audio track -> keep', () => {
    const d = decide(S.singleTrack, DEFAULT_SETTINGS);
    assert.strictEqual(d.verdict, 'clean');
    assert.strictEqual(d.reason, 'single-audio-track');
  });

  test('any-dub mode skips a Short that merely offers a dub', () => {
    const s = withSettings({ mode: 'any-dub' });
    const d = decide(S.originalDefault, s);
    assert.strictEqual(d.verdict, 'dubbed');
    assert.strictEqual(shouldSkip(d, s), true);
  });

  test('falls back to the track name when no URL is present', () => {
    const d = decide(S.namesOnly, DEFAULT_SETTINGS);
    assert.strictEqual(d.verdict, 'dubbed');
    assert.strictEqual(d.playing.confidence, 'medium');
  });

  test('localised track names are recognised', () => {
    assert.strictEqual(decide(S.localised, DEFAULT_SETTINGS).verdict, 'dubbed');
  });

  test('regression (Laznxhm2I1U): plain-named dub playing beside an annotated original -> skip', () => {
    const d = decide(S.plainDubName, DEFAULT_SETTINGS);
    assert.strictEqual(d.verdict, 'dubbed');
    assert.strictEqual(d.reason, 'not-the-original-track');
    assert.strictEqual(d.playing.id, 'en-US.10');
    assert.strictEqual(shouldSkip(d, DEFAULT_SETTINGS), true);
  });

  test('regression: the fix does not depend on the weak id heuristic', () => {
    // Same Short with the id-suffix guess still disabled (the default) must
    // skip, proving the verdict comes from elimination and not from `.10`.
    const d = decide(S.plainDubName, withSettings({ ignoreLowConfidence: true }));
    assert.strictEqual(d.verdict, 'dubbed');
  });

  test('regression mirror: annotated original playing -> keep', () => {
    const d = decide(S.plainDubNotPlaying, DEFAULT_SETTINGS);
    assert.strictEqual(d.verdict, 'clean');
    assert.strictEqual(shouldSkip(d, DEFAULT_SETTINGS), false);
  });

  test('any-dub mode also catches the plain-named dub', () => {
    const s = withSettings({ mode: 'any-dub' });
    assert.strictEqual(decide(S.plainDubName, s).verdict, 'dubbed');
    assert.strictEqual(decide(S.plainDubNotPlaying, s).verdict, 'dubbed');
  });

  test('multi-language audio with no original marker stays undecided', () => {
    const d = decide(S.multiLangNoMarkers, DEFAULT_SETTINGS);
    assert.strictEqual(d.verdict, 'unknown');
    assert.strictEqual(shouldSkip(d, DEFAULT_SETTINGS), false);
  });

  test('ids alone are not enough by default -> undecided, no skip', () => {
    const d = decide(S.idsOnly, DEFAULT_SETTINGS);
    assert.strictEqual(d.verdict, 'unknown');
    assert.strictEqual(shouldSkip(d, DEFAULT_SETTINGS), false);
  });

  test('ids are used when the weak heuristic is allowed', () => {
    const s = withSettings({ ignoreLowConfidence: false });
    const d = decide(S.idsOnly, s);
    assert.strictEqual(d.verdict, 'dubbed');
    assert.strictEqual(d.playing.confidence, 'low');
  });

  test('skipUnknown turns an undecided Short into a skip', () => {
    const s = withSettings({ skipUnknown: true });
    assert.strictEqual(shouldSkip(decide(S.idsOnly, s), s), true);
  });

  test('an audio-description track does not count as a dub', () => {
    assert.strictEqual(decide(S.withDescriptive, DEFAULT_SETTINGS).verdict, 'clean');
    assert.strictEqual(decide(S.withDescriptive, withSettings({ mode: 'any-dub' })).verdict, 'clean');
  });

  test('a live player probe overrides audioIsDefault', () => {
    const sum = Object.assign(clone(S.originalDefault), { selectedKind: 'dubbed' });
    assert.strictEqual(decide(sum, DEFAULT_SETTINGS).verdict, 'dubbed');
  });

  test('an empty summary is treated as clean, not skipped', () => {
    const d = decide({ videoId: 'x', tracks: [] }, DEFAULT_SETTINGS);
    assert.strictEqual(shouldSkip(d, DEFAULT_SETTINGS), false);
  });

  console.log('\ndecide: channel allow list');

  test('matches a channel by name', () => {
    assert.strictEqual(isAllowed(S.dubDefault, withSettings({ allowChannels: ['Test Creator'] })), true);
  });

  test('matches a channel id and tolerates an @handle', () => {
    assert.strictEqual(
      isAllowed(S.dubDefault, withSettings({ allowChannels: ['@UCtestchannelid00000000'] })),
      true
    );
  });

  test('does not match an unrelated channel', () => {
    assert.strictEqual(isAllowed(S.dubDefault, withSettings({ allowChannels: ['Someone Else'] })), false);
  });

  test('an empty allow list allows nothing through', () => {
    assert.strictEqual(isAllowed(S.dubDefault, DEFAULT_SETTINGS), false);
  });

  console.log(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length) process.exit(1);
})().catch((err) => {
  console.error('\nharness error:', err);
  process.exit(1);
});
