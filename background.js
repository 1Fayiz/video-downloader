import { classify, fromPage, pickBest, safeName } from './classify.js';

const key = (tabId) => 'tab' + tabId;
const thumbKey = (tabId) => 'thumb' + tabId;
const getList = async (tabId) => (await chrome.storage.session.get(key(tabId)))[key(tabId)] || [];
let queue = Promise.resolve(); // serialize read-modify-write so parallel requests don't drop entries

async function add(tabId, item) {
  let list = await getList(tabId);
  // Once the player has requested a real stream, streams guessed from the page are only noise (and fail on signed videos).
  if (item.guess && item.kind === 'hls' && list.some((m) => m.kind === 'hls' && !m.guess)) return;
  if (!item.guess && item.kind === 'hls') list = list.filter((m) => !(m.guess && m.kind === 'hls'));
  const path = (u) => u.split(/[?#]/)[0];
  // Exact URL match, or the same stream as a guess from the page (the guess has no token yet).
  const same = list.findIndex((m) => m.url === item.url || ((m.guess || item.guess) && path(m.url) === path(item.url)));
  if (same >= 0) {
    // A URL the player really requested beats one guessed from the page (it carries any token).
    if (item.guess || !list[same].guess) return;
    list.splice(same, 1);
  }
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
    // initiator: the site of the frame that asked for it (an embedded Loom or Vimeo player has its own).
    const initiator = /^https?:\/\//.test(d.initiator || '') ? d.initiator : undefined;
    queue = queue.then(() => add(d.tabId, { url: d.url, kind, size, initiator })).catch(console.error);
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'loading') chrome.storage.session.remove([key(tabId), thumbKey(tabId)]);
});
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove([key(tabId), thumbKey(tabId)]));

// ---- Downloads run here and in offscreen.html, never in a separate tab. ----
// Each job's state is kept in storage.session under 'jobs', so the popup can show progress whenever it's opened.
const HOST = 'com.videograbber.helper';
const ports = new Map(); // job id -> native-messaging port (helper jobs)
let jobQueue = Promise.resolve(); // serialize read-modify-write of 'jobs'

const getJobs = async () => (await chrome.storage.session.get('jobs')).jobs || {};
function updateJob(id, patch) {
  jobQueue = jobQueue.then(async () => {
    const jobs = await getJobs();
    // A finished, failed or stopped job stays that way (e.g. the helper's port closing after "done").
    if (!jobs[id] || ['done', 'error', 'stopped'].includes(jobs[id].state)) return;
    jobs[id] = { ...jobs[id], ...patch };
    await chrome.storage.session.set({ jobs });
    if (['done', 'error', 'stopped'].includes(patch.state)) finish(jobs[id]);
  }).catch(console.error);
  return jobQueue;
}
async function addJob(job) {
  jobQueue = jobQueue.then(async () => {
    const jobs = await getJobs();
    jobs[job.id] = job;
    await chrome.storage.session.set({ jobs });
  });
  await jobQueue;
}

// Video CDNs (Skool, Mux and others) only answer requests that carry the site as Referer and Origin,
// like the site's own player sends. A session rule per job adds them to the extension's requests to those hosts.
async function allowHosts(id, hosts) {
  const job = (await getJobs())[id];
  if (!job?.referer) return;
  const all = [...new Set([...(job.hosts || []), ...hosts])];
  await updateJob(id, { hosts: all });
  const origin = new URL(job.referer).origin;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [{
      id,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'referer', operation: 'set', value: origin + '/' },
          { header: 'origin', operation: 'set', value: origin },
        ],
      },
      condition: { requestDomains: all, tabIds: [chrome.tabs.TAB_ID_NONE], resourceTypes: ['xmlhttprequest'] },
    }],
  });
}

async function finish(job) {
  chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [job.id] }).catch(() => {});
  ports.delete(job.id);
  if (job.via === 'browser') chrome.runtime.sendMessage({ target: 'offscreen', type: 'release', id: job.id }).catch(() => {});
  // Close the offscreen page once no stream is being joined there.
  const busy = Object.values(await getJobs()).some((j) => j.via === 'browser' && !['done', 'error', 'stopped'].includes(j.state));
  if (!busy) chrome.offscreen.closeDocument().catch(() => {});
}

async function ensureOffscreen() {
  try {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['BLOBS'],
      justification: 'Downloads HLS streams and joins them into one MP4 file.',
    });
  } catch (e) {
    if (!/single offscreen/i.test(e.message)) throw e; // already open
  }
}

async function helperReady() {
  try { return (await chrome.runtime.sendNativeMessage(HOST, { action: 'ping' }))?.ytdlp; } catch { return false; }
}

async function start(item, tab) {
  const name = safeName(tab.title);
  const ext = new URL(item.url).pathname.match(/\.\w+$/)?.[0]?.toLowerCase();
  const thumb = (await chrome.storage.session.get(thumbKey(tab.id)))[thumbKey(tab.id)] || '';
  const id = (Date.now() % 2e9) + 1; // also the Referer rule's id
  // The CDN expects the site of the player that requested the stream: the page itself, or an embedded player's site.
  const referer = item.initiator ? item.initiator + '/' : tab.url || '';
  const job = { id, name, thumb, url: item.url, kind: item.kind, referer, state: 'starting', percent: 0, started: Date.now() };

  if (item.kind === 'file' && ext === '.mp4') {
    // Already MP4: Chrome saves it, and the popup reads its progress from chrome.downloads.
    const downloadId = await chrome.downloads.download({ url: item.url, filename: name + '.mp4' });
    return addJob({ ...job, via: 'chrome', state: 'downloading', downloadId });
  }
  if (await helperReady()) {
    // The helper (yt-dlp + ffmpeg) handles every format and saves MP4 to Downloads.
    await addJob({ ...job, via: 'helper' });
    const port = chrome.runtime.connectNative(HOST); // an open port also keeps this worker alive
    ports.set(id, port);
    port.onMessage.addListener((m) => {
      if (m.type === 'progress') updateJob(id, { state: m.percent >= 100 ? 'converting' : 'downloading', percent: m.percent ?? 0, speed: m.speed, eta: m.eta });
      else if (m.type === 'done') updateJob(id, { state: 'done', percent: 100, path: m.path });
      else if (m.type === 'error') updateJob(id, { state: 'error', error: m.error });
    });
    port.onDisconnect.addListener(() => updateJob(id, { state: 'error', error: 'The helper stopped. ' + (chrome.runtime.lastError?.message || '') }));
    port.postMessage({ action: 'download', url: item.url, name, referer });
    return;
  }
  if (item.kind === 'hls') {
    await addJob({ ...job, via: 'browser' });
    await allowHosts(id, [new URL(item.url).hostname]);
    await ensureOffscreen();
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'grab', id, url: item.url });
    return;
  }
  if (item.kind === 'file') {
    // Not MP4 and no helper to convert it: save it as it is.
    const downloadId = await chrome.downloads.download({ url: item.url, filename: name + ext });
    return addJob({ ...job, via: 'chrome', state: 'downloading', downloadId });
  }
  throw new Error(item.kind === 'embed'
    ? 'Embedded players (Vimeo, Loom, YouTube…) need yt-dlp. Use "Copy yt-dlp" and run it in Terminal.'
    : 'DASH streams need yt-dlp. Use "Copy yt-dlp" and run it in Terminal.');
}

async function stop(id) {
  const job = (await getJobs())[id];
  if (!job || ['done', 'error', 'stopped'].includes(job.state)) return;
  if (job.via === 'helper') ports.get(id)?.disconnect(); // closing the port kills yt-dlp
  if (job.via === 'browser') chrome.runtime.sendMessage({ target: 'offscreen', type: 'abort', id }).catch(() => {});
  if (job.downloadId != null) chrome.downloads.cancel(job.downloadId).catch(() => {});
  await updateJob(id, { state: 'stopped' });
}

// The finished MP4 from offscreen.html is saved with chrome.downloads; this tracks every job that uses it.
chrome.downloads.onChanged.addListener(async (d) => {
  if (!d.state && !d.error) return;
  const job = Object.values(await getJobs()).find((j) => j.downloadId === d.id);
  if (!job || job.state === 'stopped') return;
  if (d.state?.current === 'complete') updateJob(job.id, { state: 'done', percent: 100 });
  else if (d.state?.current === 'interrupted') updateJob(job.id, { state: 'error', error: 'Chrome stopped the download (' + (d.error?.current || 'interrupted') + ').' });
});

const ok = (reply, p) => { p.then((v) => reply({ ok: true, ...v }), (e) => reply({ ok: false, error: e.message })); return true; };

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === 'offscreen') return; // for offscreen.html, not for us
  switch (msg.type) {
    case 'page-media': {
      // From the content script: thumbnails, player attributes and iframes, found before playback starts.
      const tabId = sender.tab?.id;
      if (tabId == null || !Array.isArray(msg.urls)) return;
      for (const u of msg.urls.slice(0, 50)) {
        const item = fromPage(String(u));
        if (item) queue = queue.then(() => add(tabId, item)).catch(console.error);
      }
      return;
    }
    case 'thumb': {
      const tabId = sender.tab?.id;
      if (tabId == null || !/^https:\/\//.test(msg.url || '')) return;
      chrome.storage.session.get(thumbKey(tabId)).then((s) => {
        // A video's own poster beats the page's share image.
        if (msg.poster || !s[thumbKey(tabId)]) chrome.storage.session.set({ [thumbKey(tabId)]: msg.url });
      });
      return;
    }
    // From the popup ({type:'start', item, tabId}) or the on-video button ({type:'video', src}).
    case 'start':
    case 'video':
      return ok(reply, (async () => {
        // The popup names the video's tab; the on-video button is in it.
        const tab = msg.tabId != null ? await chrome.tabs.get(msg.tabId) : sender.tab;
        const item = msg.type === 'video' ? pickBest(await getList(tab.id), msg.src) : msg.item;
        if (!item) throw new Error('No video found yet. Press play first.');
        await start(item, tab);
      })());
    case 'stop':
      return ok(reply, stop(msg.id));
    case 'reveal':
      return ok(reply, (async () => {
        const job = (await getJobs())[msg.id];
        if (job?.downloadId != null) chrome.downloads.show(job.downloadId);
        else if (job?.path) await chrome.runtime.sendNativeMessage(HOST, { action: 'reveal', path: job.path });
      })());
    case 'clear':
      return ok(reply, (async () => {
        jobQueue = jobQueue.then(async () => {
          const jobs = await getJobs();
          for (const [id, j] of Object.entries(jobs)) if (['done', 'error', 'stopped'].includes(j.state)) delete jobs[id];
          await chrome.storage.session.set({ jobs });
        });
        await jobQueue;
      })());
    // From offscreen.html while it joins a stream.
    case 'job-hosts':
      return ok(reply, allowHosts(msg.id, msg.hosts));
    case 'job-update':
      updateJob(msg.id, msg.patch);
      return;
    case 'job-file':
      // The joined MP4 is a blob: URL in offscreen.html; chrome.downloads saves it to Downloads.
      return ok(reply, (async () => {
        const job = (await getJobs())[msg.id];
        if (!job || job.state === 'stopped') return;
        const downloadId = await chrome.downloads.download({ url: msg.url, filename: job.name + '.mp4' });
        await updateJob(msg.id, { state: 'saving', percent: 100, downloadId });
      })());
  }
});
