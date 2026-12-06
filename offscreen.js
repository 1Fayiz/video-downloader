// Downloads an HLS stream and joins it into one MP4, then hands a blob: URL to background.js to save.
// Runs in a hidden offscreen page, so it keeps going after the popup closes. Progress goes to background.js,
// which stores it for the popup.
import { parsePlaylist } from './hls.js';

const running = new Map(); // job id -> AbortController
const files = new Map(); // job id -> blob: URL, kept until Chrome has saved it

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== 'offscreen') return;
  if (msg.type === 'grab') grab(msg.id, msg.url);
  else if (msg.type === 'abort') running.get(msg.id)?.abort();
  else if (msg.type === 'release') { if (files.has(msg.id)) URL.revokeObjectURL(files.get(msg.id)); files.delete(msg.id); }
});

const send = (msg) => chrome.runtime.sendMessage(msg);
const report = (id, patch) => send({ type: 'job-update', id, patch }).catch(() => {});
const mb = (n) => (n / 1048576).toFixed(n < 1048576 * 100 ? 1 : 0) + ' MB';

async function grab(id, url) {
  const ctl = new AbortController();
  running.set(id, ctl);
  const allowed = new Set([new URL(url).hostname]); // background.js already set Referer/Origin for this host

  async function load(u) {
    const host = new URL(u).hostname;
    if (!allowed.has(host)) {
      allowed.add(host);
      const r = await send({ type: 'job-hosts', id, hosts: [host] });
      if (!r?.ok) throw new Error(r?.error || 'Could not prepare the download.');
    }
    const r = await fetch(u, { signal: ctl.signal });
    if (r.status === 401 || r.status === 403) {
      throw new Error(`${host} refused the download (HTTP ${r.status}). The link may have expired: reload the video page, press play, and try again.`);
    }
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${host}`);
    return r;
  }
  async function fetchBytes(u) {
    for (let attempt = 1; ; attempt++) {
      try { return await (await load(u)).arrayBuffer(); }
      catch (e) { if (attempt === 3 || ctl.signal.aborted) throw e; }
    }
  }

  try {
    report(id, { state: 'downloading', percent: 0 });
    let pl = parsePlaylist(await (await load(url)).text(), url);
    if (pl.variants.length) {
      if (pl.separateAudio) throw new Error('This stream keeps its audio separate. Use "Copy yt-dlp" instead.');
      const best = pl.variants.sort((a, b) => b.bandwidth - a.bandwidth)[0];
      pl = parsePlaylist(await (await load(best.url)).text(), best.url);
    }
    if (pl.encrypted) throw new Error('This stream is encrypted, so it can\'t be saved here. Try "Copy yt-dlp".');
    if (!pl.segments.length) throw new Error('The playlist has no video segments.');

    // fMP4 segments already join into a valid .mp4; MPEG-TS segments are remuxed (no re-encode) by mux.js.
    const urls = pl.init ? [pl.init, ...pl.segments] : pl.segments;
    const parts = [];
    let add = (buf) => parts.push(new Uint8Array(buf));
    if (!pl.init) {
      const tx = new muxjs.mp4.Transmuxer();
      let wroteInit = false;
      tx.on('data', (s) => {
        if (!wroteInit) { parts.push(s.initSegment); wroteInit = true; }
        parts.push(s.data);
      });
      add = (buf) => { tx.push(new Uint8Array(buf)); tx.flush(); };
    }

    const startedAt = Date.now();
    let bytes = 0, lastReport = 0;
    // Fetch 6 segments ahead but add them in order.
    const inflight = urls.slice(0, 6).map(fetchBytes);
    inflight.forEach((p) => p.catch(() => {}));
    for (let i = 0, next = 6; i < urls.length; i++) {
      const buf = await inflight[i];
      inflight[i] = null;
      if (next < urls.length) { const p = fetchBytes(urls[next++]); p.catch(() => {}); inflight.push(p); }
      add(buf);
      bytes += buf.byteLength;
      if (Date.now() - lastReport > 400 || i === urls.length - 1) {
        lastReport = Date.now();
        const secs = Math.max((Date.now() - startedAt) / 1000, 0.5);
        const left = Math.round((secs / (i + 1)) * (urls.length - i - 1));
        report(id, {
          state: 'downloading',
          percent: ((i + 1) / urls.length) * 100,
          size: mb(bytes),
          speed: mb(bytes / secs) + '/s',
          eta: left ? `${Math.floor(left / 60)}m ${left % 60}s` : '',
        });
      }
    }

    const file = URL.createObjectURL(new Blob(parts, { type: 'video/mp4' }));
    files.set(id, file);
    const r = await send({ type: 'job-file', id, url: file });
    if (!r?.ok) throw new Error(r?.error || 'Could not save the file.');
  } catch (e) {
    if (!ctl.signal.aborted) report(id, { state: 'error', error: e.message });
  } finally {
    running.delete(id);
  }
}
