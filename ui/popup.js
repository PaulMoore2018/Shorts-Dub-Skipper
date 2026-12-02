'use strict';

const API = typeof chrome !== 'undefined' ? chrome : browser;

const MODE_HINTS = {
  'playing-dub': 'Skips only when the track YouTube picked for you is an AI dub.',
  'any-dub': 'Skips any Short that has a dub track at all, even if you would hear the original.'
};

const $ = (id) => document.getElementById(id);

function today() {
  return new Date().toISOString().slice(0, 10);
}

function timeAgo(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

function renderRecent(recent) {
  const ul = $('recent');
  const empty = $('recentEmpty');
  ul.textContent = '';

  if (!recent || !recent.length) {
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  for (const item of recent.slice(0, 8)) {
    const li = document.createElement('li');

    const title = document.createElement('div');
    title.textContent = item.title || item.videoId || '(untitled)';
    li.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'who';
    const played = (item.tracks || []).find((t) => t.isDefault) || null;

    meta.append(document.createTextNode(`${item.author || 'unknown channel'} · `));
    if (played && played.name) {
      const tr = document.createElement('span');
      tr.className = 'track';
      tr.textContent = played.name;
      meta.appendChild(tr);
      meta.append(document.createTextNode(' · '));
    }
    meta.append(document.createTextNode(timeAgo(item.ts)));
    li.appendChild(meta);

    ul.appendChild(li);
  }
}

function load() {
  API.storage.sync.get({ enabled: true, mode: 'playing-dub' }, (s) => {
    $('enabled').checked = s.enabled !== false;
    $('mode').value = s.mode || 'playing-dub';
    $('modeHint').textContent = MODE_HINTS[$('mode').value] || '';
  });

  API.storage.local.get({ skippedTotal: 0, skippedToday: 0, day: today(), recent: [] }, (st) => {
    $('today').textContent = st.day === today() ? st.skippedToday || 0 : 0;
    $('total').textContent = st.skippedTotal || 0;
    renderRecent(st.recent);
  });
}

$('enabled').addEventListener('change', (e) => {
  API.storage.sync.set({ enabled: e.target.checked });
});

$('mode').addEventListener('change', (e) => {
  API.storage.sync.set({ mode: e.target.value });
  $('modeHint').textContent = MODE_HINTS[e.target.value] || '';
});

$('options').addEventListener('click', () => {
  API.runtime.openOptionsPage();
});

$('clear').addEventListener('click', () => {
  API.storage.local.set({ skippedTotal: 0, skippedToday: 0, day: today(), recent: [] }, load);
});

load();
