import { parsePlaylist } from './hls.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const name = params.get('name') || 'video';
const status = (t, cls = '') => { $('status').textContent = t; $('status').className = cls; };
const mb = (n) => (n / 1048576).toFixed(n < 1048576 * 100 ? 1 : 0) + ' MB';
const HOST = 'com.videograbber.helper';
const kind = params.get('kind') || 'hls';
function setBar(pct) {
  pct = Math.floor(pct);
  $('fill').style.width = pct + '%';
  $('track').setAttribute('aria-valuenow', pct);
  $('pct').textContent = pct + '%';
}
function progress(done, total, bytes, startedAt) {
  const secs = (Date.now() - startedAt) / 1000;
  const eta = done && Math.round((secs / done) * (total - done));
  setBar((done / total) * 100);
  $('detail').textContent = `${mb(bytes)} · ${mb(bytes / Math.max(secs, 1))}/s` + (eta ? ` · ${Math.floor(eta / 60)}m ${eta % 60}s left` : '');
}
$('name').textContent = document.title = name;
const thumbUrl = params.get('thumb') || '';
if (thumbUrl.startsWith('https://')) {
  const img = Object.assign(new Image(), { alt: '', referrerPolicy: 'no-referrer', src: thumbUrl });
  img.onload = () => $('thumb').classList.add('has-img');
  img.onerror = () => img.remove();
  $('thumb').append(img);
}

async function load(url) {
  const r = await fetch(url);
  if (r.status === 401 || r.status === 403) {
    throw new Error(`${new URL(url).hostname} refused the download (HTTP ${r.status}). The link may have expired: reload the video page, press play, and try again.`);
  }
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).hostname}`);
  return r;
}

// Video CDNs (Skool, Mux and others) only answer requests that look like they come from the site's own player,
// which sends the site as Referer and Origin. This tab's requests get the same headers through a session rule,
// removed again when the tab closes (see background.js).
async function sendAsPage() {
  const ref = params.get('referer') || '';
  if (!/^https?:\/\//.test(ref)) return;
  const tab = await chrome.tabs.getCurrent();
  if (!tab) return;
  const origin = new URL(ref).origin;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [tab.id],
    addRules: [{
      id: tab.id,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'referer', operation: 'set', value: origin + '/' },
          { header: 'origin', operation: 'set', value: origin },
        ],
      },
      condition: { tabIds: [tab.id], resourceTypes: ['xmlhttprequest'] },
    }],
  });
}

async function getMedia(url) {
  let pl = parsePlaylist(await (await load(url)).text(), url);
  if (pl.variants.length) {
    if (pl.separateAudio) throw new Error('Audio is a separate stream on this site. Use the yt-dlp command instead.');
    const best = pl.variants.sort((a, b) => b.bandwidth - a.bandwidth)[0];
    pl = parsePlaylist(await (await load(best.url)).text(), best.url);
  }
  if (pl.encrypted) throw new Error('This stream is encrypted, so it cannot be saved here.');
  if (!pl.segments.length) throw new Error('Playlist has no video segments.');
  return pl;
}

async function fetchBytes(url) {
  for (let attempt = 1; ; attempt++) {
    try { return await (await load(url)).arrayBuffer(); }
    catch (e) { if (attempt === 3) throw e; }
  }
}

// Preferred: the local helper (yt-dlp + ffmpeg) handles every format and saves to Downloads.
function helperMode() {
  status('Ready. Saves to your Downloads folder as MP4.');
  $('save').textContent = 'Download as MP4';
  $('save').disabled = false;
  $('save').onclick = () => {
    $('save').disabled = true;
    status('Starting…');
    let finished = false;
    const port = chrome.runtime.connectNative(HOST); // closing this tab cancels the download
    port.onMessage.addListener((m) => {
      if (m.type === 'progress') {
        if (m.percent != null) setBar(m.percent);
        const known = (v) => v && !/unknown|^NA$|N\/A/i.test(v);
        $('detail').textContent = [known(m.speed) && m.speed, known(m.eta) && m.eta + ' left'].filter(Boolean).join(' · ');
        status(m.percent >= 100 ? 'Finishing up (converting to MP4)…' : 'Downloading…');
      } else if (m.type === 'done') {
        finished = true;
        setBar(100);
        status('✓ Saved ' + m.path, 'ok');
        $('save').textContent = 'Saved';
        $('reveal').hidden = false;
        $('reveal').onclick = () => chrome.runtime.sendNativeMessage(HOST, { action: 'reveal', path: m.path });
      } else if (m.type === 'error') {
        finished = true;
        status('Failed: ' + m.error, 'err');
        $('save').disabled = false;
      }
    });
    port.onDisconnect.addListener(() => {
      if (finished) return;
      status('Failed: the helper stopped. ' + (chrome.runtime.lastError?.message || ''), 'err');
      $('save').disabled = false;
    });
    port.postMessage({ action: 'download', url: params.get('url'), name, referer: params.get('referer') });
  };
}

let helper = null;
try { helper = await chrome.runtime.sendNativeMessage(HOST, { action: 'ping' }); } catch { /* helper not installed */ }
if (helper?.ytdlp) helperMode();
else if (kind === 'hls') {
  try { await sendAsPage(); } catch (e) { console.warn('Could not set Referer/Origin:', e); }
  await browserMode();
}
else if (kind === 'embed') status('This video plays in an embedded player (Vimeo, Loom, YouTube…). Use "Copy yt-dlp" in the popup and run it in Terminal, or install the MP4 helper.', 'err');
else status(`This ${kind === 'dash' ? 'DASH stream' : 'video'} needs the MP4 helper. Run "python helper/install.py" once, then restart Chrome.`, 'err');

// Fallback without the helper: HLS only, remuxed to MP4 in the browser.
async function browserMode() {
try {
  const pl = await getMedia(params.get('url'));
  const urls = pl.init ? [pl.init, ...pl.segments] : pl.segments;
  status(`Ready to save. About ${Math.round(pl.segments.length * pl.targetDuration / 60) || '?'} min of video.`);
  $('save').disabled = false;
  $('save').onclick = async () => {
    let out;
    try {
      const handle = await showSaveFilePicker({ suggestedName: name + '.mp4' });
      $('save').disabled = true;
      out = await handle.createWritable();
      // fMP4 segments already join into a valid .mp4; MPEG-TS segments get remuxed (no re-encode) by mux.js.
      let write = (buf) => out.write(buf);
      if (!pl.init) {
        const tx = new muxjs.mp4.Transmuxer();
        const ready = [];
        let wroteInit = false;
        tx.on('data', (s) => {
          if (!wroteInit) { ready.push(s.initSegment); wroteInit = true; }
          ready.push(s.data);
        });
        write = async (buf) => {
          tx.push(new Uint8Array(buf));
          tx.flush();
          for (const part of ready.splice(0)) await out.write(part);
        };
      }
      const startedAt = Date.now();
      let bytes = 0;
      status('Downloading and converting to MP4…');
      // Fetch 6 segments ahead but write them in order.
      const inflight = urls.slice(0, 6).map(fetchBytes);
      inflight.forEach((p) => p.catch(() => {}));
      for (let i = 0, next = 6; i < urls.length; i++) {
        const buf = await inflight[i];
        inflight[i] = null;
        if (next < urls.length) { const p = fetchBytes(urls[next++]); p.catch(() => {}); inflight.push(p); }
        await write(buf);
        bytes += buf.byteLength;
        progress(i + 1, urls.length, bytes, startedAt);
      }
      await out.close();
      status(`✓ Saved ${mb(bytes)} as MP4. You can close this tab.`, 'ok');
      $('save').textContent = 'Saved';
    } catch (e) {
      if (e.name === 'AbortError' && !out) return; // user cancelled the save dialog
      await out?.abort().catch(() => {});
      status('Failed: ' + e.message, 'err');
      $('save').disabled = false;
    }
  };
} catch (e) {
  status('Failed: ' + e.message, 'err');
}
}
