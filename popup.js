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
  };
  return b;
}

function copyButton(m) {
  // Fallback for streams: a command to run by hand in a terminal.
  const b = el('<button>Copy yt-dlp</button>');
  b.onclick = async () => {
    await navigator.clipboard.writeText(`yt-dlp --referer "${tab.url}" -o "${title}.%(ext)s" "${m.url}"`);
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
const [best, ...rest] = list.sort((a, b) => rank[a.kind] - rank[b.kind] || !!a.guess - !!b.guess || b.size - a.size);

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
  if (best.size) {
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
    $('.size', pin).textContent = mb(m.size) || KIND[m.kind];
    $('.host', pin).textContent = host(m.url);
    $('.host', pin).title = m.url;
    $('.actions', pin).append(downloadButton(m, 'Save'));
    if (m.kind !== 'file') $('.actions', pin).append(copyButton(m));
    grid.append(pin);
  });
  $('#main').append(grid);
}
