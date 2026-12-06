// Downloads an HLS stream (and its separate audio stream, if any) and joins it into one MP4, then hands a blob: URL to background.js to save.
// Runs in a hidden offscreen page, so it keeps going after the popup closes. Progress goes to background.js,
// which stores it for the popup.
import { audioFor, parsePlaylist } from './hls.js';
import { joinTracks } from './mp4join.js';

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

  // Signed CDNs like Loom's (CloudFront) put the signature only on the playlist's own URL, and their player copies
  // that query onto every link in the playlist. A link without its own query that gets refused is retried with its
  // playlist's query; once that works, the rest of this download gets the query up front.
  let inheritQuery = false;
  const withParentQuery = (u, parent) => {
    if (!parent) return null;
    const c = new URL(u), p = new URL(parent);
    if (c.search || !p.search) return null;
    c.search = p.search;
    return c.href;
  };

  // Returns the response; response.url is where it came from (with any added query, after redirects).
  async function load(u, parent) {
    let alt = withParentQuery(u, parent);
    if (alt && inheritQuery) { u = alt; alt = null; }
    const host = new URL(u).hostname;
    if (!allowed.has(host)) {
      allowed.add(host);
      const r = await send({ type: 'job-hosts', id, hosts: [host] });
      if (!r?.ok) throw new Error(r?.error || 'Could not prepare the download.');
    }
    let r = await fetch(u, { signal: ctl.signal });
    if ((r.status === 401 || r.status === 403) && alt) {
      const retry = await fetch(alt, { signal: ctl.signal });
      if (retry.ok) { inheritQuery = true; r = retry; }
    }
    if (r.status === 401 || r.status === 403) {
      throw new Error(`${host} refused the download (HTTP ${r.status}). The link may have expired: reload the video page, press play, and try again.`);
    }
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${host}`);
    return r;
  }
  async function fetchBytes(u, parent) {
    for (let attempt = 1; ; attempt++) {
      try { return await (await load(u, parent)).arrayBuffer(); }
      catch (e) { if (attempt === 3 || ctl.signal.aborted) throw e; }
    }
  }
  // Links in a playlist are relative to where it was actually served from (after redirects, with its query).
  async function playlist(u, parent) {
    const r = await load(u, parent);
    const pl = parsePlaylist(await r.text(), r.url || u);
    pl.url = r.url || u;
    return pl;
  }

  // Fetches every task's bytes, 6 ahead, and hands them to use() in task order. Reports progress as it goes.
  async function fetchAll(tasks, use) {
    const startedAt = Date.now();
    let bytes = 0, lastReport = 0;
    const inflight = tasks.slice(0, 6).map((t) => fetchBytes(t.url, t.parent));
    inflight.forEach((p) => p.catch(() => {}));
    for (let i = 0, next = 6; i < tasks.length; i++) {
      const buf = await inflight[i];
      inflight[i] = null;
      if (next < tasks.length) { const t = tasks[next++]; const p = fetchBytes(t.url, t.parent); p.catch(() => {}); inflight.push(p); }
      use(tasks[i], new Uint8Array(buf));
      bytes += buf.byteLength;
      if (Date.now() - lastReport > 400 || i === tasks.length - 1) {
        lastReport = Date.now();
        const secs = Math.max((Date.now() - startedAt) / 1000, 0.5);
        const left = Math.round((secs / (i + 1)) * (tasks.length - i - 1));
        report(id, {
          state: 'downloading',
          percent: ((i + 1) / tasks.length) * 100,
          size: mb(bytes),
          speed: mb(bytes / secs) + '/s',
          eta: left ? `${Math.floor(left / 60)}m ${left % 60}s` : '',
        });
      }
    }
  }

  try {
    report(id, { state: 'downloading', percent: 0 });
    let video = await playlist(url);
    let audio = null;
    if (video.variants.length) {
      const master = video;
      const best = master.variants.sort((a, b) => b.bandwidth - a.bandwidth)[0];
      video = await playlist(best.url, master.url);
      const audioUrl = audioFor(master, best); // Skool (Mux) and Loom send audio as its own stream
      if (audioUrl) audio = await playlist(audioUrl, master.url);
    }
    const streams = audio ? [video, audio] : [video];
    for (const pl of streams) {
      if (pl.encrypted) throw new Error('This stream is encrypted, so it can\'t be saved here. Try "Copy yt-dlp".');
      if (pl.byteRange) throw new Error('This stream uses byte ranges, which can\'t be saved here yet. Try "Copy yt-dlp".');
      if (!pl.segments.length) throw new Error('The playlist has no video segments.');
    }
    const parts = await toMp4(streams);
    const file = URL.createObjectURL(new Blob(parts, { type: 'video/mp4' }));
    files.set(id, file);
    const r = await send({ type: 'job-file', id, url: file });
    if (!r?.ok) throw new Error(r?.error || 'Could not save the file.');
  } catch (e) {
    if (!ctl.signal.aborted) report(id, { state: 'error', error: e.message });
  } finally {
    running.delete(id);
  }

  // Turns each stream into fragmented MP4 (mux.js remuxes MPEG-TS or AAC, no re-encode), then builds one MP4
  // file from them (mp4join.js): one stream, or video and audio as separate streams. Original timestamps are
  // kept so separate streams stay in sync.
  async function toMp4(pls) {
    const tracks = pls.map((pl) => ({ pl, init: null, segments: [], tx: null }));
    for (const t of tracks) {
      if (t.pl.init) continue;
      t.tx = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: true });
      t.tx.on('data', (s) => { t.init ||= s.initSegment; t.segments.push(s.data); });
    }
    // Download the streams side by side, so progress covers all of them and none waits for another.
    const tasks = tracks.flatMap((t, n) => [
      ...(t.pl.init ? [{ n, url: t.pl.init, parent: t.pl.url, init: true, at: -1 }] : []),
      ...t.pl.segments.map((u, i) => ({ n, url: u, parent: t.pl.url, at: i / t.pl.segments.length })),
    ]).sort((a, b) => a.at - b.at);
    await fetchAll(tasks, (task, buf) => {
      const t = tracks[task.n];
      if (task.init) t.init = buf;
      else if (t.tx) { t.tx.push(buf); t.tx.flush(); }
      else t.segments.push(buf);
    });
    tracks.forEach((t, n) => { if (!t.init) throw new Error(`Couldn't read the ${n ? 'audio' : 'video'} stream.`); });
    return joinTracks(tracks);
  }
}
