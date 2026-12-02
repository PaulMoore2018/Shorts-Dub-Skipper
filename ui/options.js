'use strict';

const API = typeof chrome !== 'undefined' ? chrome : browser;
const DEFAULTS = globalThis.YTDS.DEFAULT_SETTINGS;

const BOOLS = [
  'enabled',
  'skipUnknown',
  'ignoreLowConfidence',
  'muteWhileDeciding',
  'showToast',
  'debug'
];
const NUMBERS = ['skipDelayMs', 'decisionTimeoutMs', 'maxConsecutiveSkips'];

const $ = (id) => document.getElementById(id);

function fill(s) {
  for (const k of BOOLS) $(k).checked = !!s[k];
  for (const k of NUMBERS) $(k).value = s[k];
  $('mode').value = s.mode;
  $('allowChannels').value = (s.allowChannels || []).join('\n');
}

function collect() {
  const out = { mode: $('mode').value };
  for (const k of BOOLS) out[k] = $(k).checked;
  for (const k of NUMBERS) {
    const n = Number($(k).value);
    out[k] = Number.isFinite(n) ? n : DEFAULTS[k];
  }
  out.allowChannels = $('allowChannels')
    .value.split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return out;
}

function flash(text) {
  $('saved').textContent = text;
  setTimeout(() => ($('saved').textContent = ''), 2200);
}

API.storage.sync.get(DEFAULTS, (s) => fill(Object.assign({}, DEFAULTS, s)));

$('save').addEventListener('click', () => {
  API.storage.sync.set(collect(), () => flash('Saved. Reload any open Shorts tab.'));
});

$('reset').addEventListener('click', () => {
  fill(DEFAULTS);
  API.storage.sync.set(DEFAULTS, () => flash('Defaults restored.'));
});

// The on/off switch in the header applies immediately, like it does in the popup.
$('enabled').addEventListener('change', (e) => {
  API.storage.sync.set({ enabled: e.target.checked });
});
