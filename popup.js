import { safeName } from './classify.js';

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const store = await chrome.storage.session.get(['tab' + tab.id, 'thumb' + tab.id]);
const list = store['tab' + tab.id] || [];
const thumb = store['thumb' + tab.id];
const title = safeName(tab.title);
const mb = (n) => (!n ? '' : n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : (n / 1048576).toFixed(1) + ' MB');
const host = (u) => new URL(u).hostname.replace(/^www\./, '');
const KIND = { hls: 'Stream', file: 'File', dash: 'DASH', embed: 'Player' };
const $ = (sel, root = document) => root.querySelector(sel);

function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

function chip(m) {
  const ext = m.kind === 'file' ? m.url.match(/\.(\w+)(?:\?|$)/)?.[1] : '';
  const c = el('<span class="chip"></span>');
  c.className = 'chip ' + m.kind;
  c.textContent = ext || KIND[m.kind];
  return c;
}

function downloadButton(m, label) {
  const b = el('<button class="primary"></button>');
  b.textContent = label;
  b.onclick = async () => {
    b.disabled = true;
    const r = await chrome.runtime.sendMessage({ type: 'start', item: m, tabId: tab.id });
    b.textContent = r.ok ? '✓ Started' : r.error;
    b.title = r.ok ? '' : r.error;
    if (r.ok) document.querySelector('#jobs')?.scrollIntoView({ behavior: 'smooth' });
    // Progress and errors show under Downloads; the button goes back to normal so it can be used again.
    setTimeout(() => { b.textContent = label; b.title = ''; b.disabled = false; }, r.ok ? 2000 : 6000);
  };
  return b;
}

function copyButton(m) {
  // Fallback for streams: a command to run by hand in a terminal.
  const b = el('<button>Copy yt-dlp</button>');
  b.onclick = async () => {
    // Signed playlists (Loom) need their query copied onto every link in them, as the site's player does.
    const signed = /\.(m3u8|mpd)\?/i.test(m.url) ? ' --extractor-args "generic:fragment_query;variant_query"' : '';
    await navigator.clipboard.writeText(`yt-dlp --referer "${m.initiator ? m.initiator + '/' : tab.url}"${signed} -o "${title}.%(ext)s" "${m.url}"`);
    b.textContent = '✓ Copied';
  };
  return b;
}

$('#empty').hidden = list.length > 0;
if (list.length) {
  $('#count').hidden = false;
  $('#count').textContent = `${list.length} found`;
}

// Streams first (they're the whole lecture), then files biggest first.
const rank = { hls: 0, file: 1, dash: 2, embed: 3 };
// Streams keep the order they were found in: players load the main playlist (the one with audio) first.
const [best, ...rest] = list.sort((a, b) => rank[a.kind] - rank[b.kind] || !!a.guess - !!b.guess || (a.kind === 'file' ? b.size - a.size : 0));

if (best) {
  const hero = el(`<article class="hero">
      <div class="thumb"></div>
      <div class="body"><h2></h2><div class="meta"><span class="muted host"></span></div><div class="actions"></div></div>
    </article>`);
  const frame = $('.thumb', hero);
  if (thumb) {
    const img = el('<img alt="" referrerpolicy="no-referrer">');
    img.onload = () => frame.classList.add('has-img');
    img.onerror = () => img.remove();
    img.src = thumb;
    frame.append(img);
  }
  const save = downloadButton(best, 'Download MP4');
  save.classList.add('save');
  frame.append(save);
  $('h2', hero).textContent = tab.title || 'Untitled video';
  $('.meta', hero).prepend(chip(best));
  if (best.size && best.kind === 'file') {
    const size = el('<span class="chip plain"></span>');
    size.textContent = mb(best.size);
    $('.meta', hero).insertBefore(size, $('.host', hero));
  }
  $('.host', hero).textContent = host(best.url);
  $('.host', hero).title = best.url;
  if (best.kind === 'file') $('.actions', hero).remove();
  else $('.actions', hero).append(copyButton(best));
  $('#main').append(hero);
}

if (rest.length) {
  $('#main').append(el('<div class="section">More from this page</div>'));
  const grid = el('<div class="grid"></div>');
  rest.forEach((m, i) => {
    const pin = el('<div class="pin"><div class="size"></div><div class="muted host"></div><div class="actions"></div></div>');
    pin.style.setProperty('--i', i);
    pin.prepend(chip(m));
    $('.size', pin).textContent = (m.kind === 'file' && mb(m.size)) || KIND[m.kind];
    $('.host', pin).textContent = host(m.url);
    $('.host', pin).title = m.url;
    $('.actions', pin).append(downloadButton(m, 'Save'));
    if (m.kind !== 'file') $('.actions', pin).append(copyButton(m));
    grid.append(pin);
  });
  $('#main').append(grid);
}

// ---- Downloads: they run in the background; this shows them and updates live. ----
const FINAL = ['done', 'error', 'stopped'];
const LABEL = { starting: 'Starting…', downloading: 'Downloading', converting: 'Converting to MP4…', saving: 'Saving…' };
const cards = new Map(); // job id -> card element
const jobsBox = $('#jobs');

function jobCard(j) {
  const c = el(`<article class="job">
      <div class="thumb"></div>
      <div class="info">
        <p class="name"></p>
        <div class="row"><div class="bar"><div class="fill"></div><span><b class="pct"></b><b class="speed"></b></span></div></div>
        <p class="msg" hidden></p>
      </div>
    </article>`);
  if (j.thumb) {
    const img = el('<img alt="" referrerpolicy="no-referrer">');
    img.onload = () => $('.thumb', c).classList.add('has-img');
    img.onerror = () => img.remove();
    img.src = j.thumb;
    $('.thumb', c).append(img);
  }
  $('.name', c).textContent = j.name + '.mp4';
  $('.name', c).title = j.name;
  return c;
}

function paint(c, j) {
  const pct = Math.max(0, Math.min(100, Math.floor(j.percent || 0)));
  $('.fill', c).style.width = (FINAL.includes(j.state) && j.state !== 'done' ? 0 : pct) + '%';
  $('.pct', c).textContent = j.state === 'done' ? '100%' : FINAL.includes(j.state) ? '' : (j.state === 'downloading' ? pct + '%' : LABEL[j.state] || '');
  $('.speed', c).textContent = j.state === 'downloading' ? [j.speed, j.eta && j.eta + ' left'].filter(Boolean).join(' · ') : '';
  const row = $('.row', c);
  row.querySelectorAll('button').forEach((b) => b.remove());
  const msg = $('.msg', c);
  msg.hidden = !FINAL.includes(j.state);
  msg.className = 'msg ' + (j.state === 'done' ? 'ok' : j.state === 'error' ? 'err' : 'muted');
  msg.textContent = j.state === 'done' ? '✓ Saved to Downloads' : j.state === 'error' ? j.error : 'Stopped';
  if (!FINAL.includes(j.state)) {
    const stop = el('<button class="stop">Stop</button>');
    stop.onclick = () => { stop.disabled = true; chrome.runtime.sendMessage({ type: 'stop', id: j.id }); };
    row.append(stop);
  } else if (j.state === 'done' && (j.downloadId != null || j.path)) {
    const show = el('<button>Show in folder</button>');
    show.onclick = () => chrome.runtime.sendMessage({ type: 'reveal', id: j.id });
    row.append(show);
  }
}

function renderJobs(jobs) {
  const list = Object.values(jobs || {}).sort((a, b) => b.started - a.started);
  if (!list.length) { jobsBox.replaceChildren(); cards.clear(); return; }
  let head = $('.jobs-head', jobsBox);
  if (!head) {
    head = el('<div class="jobs-head"><span>Downloads</span><button>Clear finished</button></div>');
    $('button', head).onclick = () => chrome.runtime.sendMessage({ type: 'clear' });
    jobsBox.prepend(head);
  }
  $('button', head).hidden = !list.some((j) => FINAL.includes(j.state));
  for (const [id, c] of cards) if (!jobs[id]) { c.remove(); cards.delete(id); }
  for (const j of list) {
    let c = cards.get(String(j.id));
    if (!c) { c = jobCard(j); cards.set(String(j.id), c); }
    paint(c, j);
    jobsBox.append(c); // keeps newest-first order
  }
  $('#empty').hidden = true; // with downloads showing, the empty-state picture is just noise
}

// Plain MP4 files are saved by Chrome itself: read their progress from chrome.downloads.
let current = {};
async function pollChrome() {
  for (const j of Object.values(current)) {
    if (j.via !== 'chrome' || FINAL.includes(j.state) || j.downloadId == null) continue;
    const [d] = await chrome.downloads.search({ id: j.downloadId });
    if (!d) continue;
    const c = cards.get(String(j.id));
    if (c && d.totalBytes > 0) paint(c, { ...j, state: 'downloading', percent: (d.bytesReceived / d.totalBytes) * 100, speed: mb(d.bytesReceived) + ' of ' + mb(d.totalBytes) });
  }
}

current = (await chrome.storage.session.get('jobs')).jobs || {};
renderJobs(current);
chrome.storage.session.onChanged.addListener((ch) => { if (ch.jobs) renderJobs((current = ch.jobs.newValue || {})); });
setInterval(pollChrome, 500);
