import { classify, pickBest, safeName } from './classify.js';

const key = (tabId) => 'tab' + tabId;
const thumbKey = (tabId) => 'thumb' + tabId;
const getList = async (tabId) => (await chrome.storage.session.get(key(tabId)))[key(tabId)] || [];
let queue = Promise.resolve(); // serialize read-modify-write so parallel requests don't drop entries

async function add(tabId, item) {
  const list = await getList(tabId);
  if (list.some((m) => m.url === item.url)) return;
  list.push(item);
  await chrome.storage.session.set({ [key(tabId)]: list });
  chrome.action.setBadgeBackgroundColor({ tabId, color: '#e8445a' });
  chrome.action.setBadgeText({ tabId, text: String(list.length) });
}

chrome.webRequest.onResponseStarted.addListener(
  (d) => {
    if (d.tabId < 0) return;
    const h = Object.fromEntries((d.responseHeaders || []).map((x) => [x.name.toLowerCase(), x.value]));
    const kind = classify(d.url, h['content-type']);
    if (!kind) return;
    // Range responses report the chunk length; the full size is after the slash in content-range.
    const size = +(h['content-range']?.split('/')[1] || h['content-length'] || 0);
    queue = queue.then(() => add(d.tabId, { url: d.url, kind, size })).catch(console.error);
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') chrome.storage.session.remove([key(tabId), thumbKey(tabId)]);
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove([key(tabId), thumbKey(tabId)]));

async function start(item, tab) {
  const name = safeName(tab.title);
  const ext = new URL(item.url).pathname.match(/\.\w+$/)?.[0];
  if (item.kind === 'file' && ext === '.mp4') {
    await chrome.downloads.download({ url: item.url, filename: name + ext }); // already MP4: let Chrome save it
  } else {
    // Streams and non-MP4 files go through the save page, which converts to MP4.
    const thumb = (await chrome.storage.session.get(thumbKey(tab.id)))[thumbKey(tab.id)] || '';
    const q = new URLSearchParams({ url: item.url, name, kind: item.kind, referer: tab.url || '', thumb });
    await chrome.tabs.create({ url: chrome.runtime.getURL('download.html') + '?' + q, openerTabId: tab.id });
  }
}

// From the popup: {type:'start', item, tabId}. From the on-video button: {type:'video', src}.
// From the content script: {type:'thumb', url, poster} — a preview image for the cards.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type === 'thumb') {
    const tabId = sender.tab?.id;
    if (tabId == null || !/^https:\/\//.test(msg.url || '')) return;
    chrome.storage.session.get(thumbKey(tabId)).then((s) => {
      // A video's own poster beats the page's share image.
      if (msg.poster || !s[thumbKey(tabId)]) chrome.storage.session.set({ [thumbKey(tabId)]: msg.url });
    });
    return;
  }
  (async () => {
    const tab = sender.tab || (await chrome.tabs.get(msg.tabId));
    const item = msg.type === 'video' ? pickBest(await getList(tab.id), msg.src) : msg.item;
    if (!item) throw new Error('No video found yet. Press play first.');
    await start(item, tab);
  })().then(() => reply({ ok: true }), (e) => reply({ ok: false, error: e.message }));
  return true; // reply is async
});
