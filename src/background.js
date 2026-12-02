/**
 * Shorts Dub Skipper - service worker
 * Keeps the toolbar badge showing today's skip count and nothing more.
 */

const DEFAULTS = { enabled: true };

function today() {
  return new Date().toISOString().slice(0, 10);
}

async function refreshBadge() {
  try {
    const sync = await chrome.storage.sync.get(DEFAULTS);
    const local = await chrome.storage.local.get({ skippedToday: 0, day: today() });

    if (sync.enabled === false) {
      await chrome.action.setBadgeText({ text: 'off' });
      await chrome.action.setBadgeBackgroundColor({ color: '#6b6b70' });
      return;
    }

    const n = local.day === today() ? local.skippedToday || 0 : 0;
    await chrome.action.setBadgeText({ text: n > 0 ? String(n) : '' });
    await chrome.action.setBadgeBackgroundColor({ color: '#e83a3a' });
  } catch (_) {
    /* the badge is cosmetic; never throw here */
  }
}

chrome.runtime.onInstalled.addListener(refreshBadge);
chrome.runtime.onStartup.addListener(refreshBadge);
chrome.storage.onChanged.addListener((changes, area) => {
  if (
    (area === 'local' && (changes.skippedToday || changes.day)) ||
    (area === 'sync' && changes.enabled)
  ) {
    refreshBadge();
  }
});

refreshBadge();
