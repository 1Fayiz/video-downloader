// Floats a "Download" pill over the top-right corner of every visible <video>.
// ponytail: videos inside closed shadow DOM players aren't found; the toolbar popup still lists them.
(() => {
  const LABEL = '⬇ Download';
  const pills = new Map(); // video -> host element

  function makePill(video) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;top:0;left:0;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'closed' }); // keeps the site's CSS out
    root.innerHTML = `<style>
      button { all: unset; box-sizing: border-box; transform: translateX(-100%); cursor: pointer;
        font: 700 14px/1 "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif;
        color: #fff; background: #e8445a; padding: 12px 18px; border-radius: 999px;
        box-shadow: 0 2px 10px rgba(0, 0, 0, .25); white-space: nowrap; max-width: 320px;
        overflow: hidden; text-overflow: ellipsis; opacity: .9;
        transition: opacity .15s, background-color .15s, scale .12s; }
      button:hover, button:focus-visible { opacity: 1; background: #cf2f46; }
      button:active { scale: .96; }
      button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
    </style><button type="button" aria-label="Download this video">${LABEL}</button>`;
    const btn = root.querySelector('button');
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation(); // don't pause/play the video underneath
      btn.textContent = 'Starting…';
      let r;
      try { r = await chrome.runtime.sendMessage({ type: 'video', src: video.currentSrc }); }
      catch { r = { ok: false, error: 'Extension was reloaded. Refresh this page.' }; }
      btn.textContent = r.ok ? '✓ Started' : r.error;
      btn.title = r.ok ? '' : r.error;
      setTimeout(() => { btn.textContent = LABEL; btn.title = ''; }, r.ok ? 2500 : 6000);
    });
    (document.fullscreenElement || document.documentElement).append(host);
    return host;
  }

  function place() {
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      const visible = r.width >= 200 && r.height >= 120 && r.bottom > 0 && r.top < innerHeight;
      let host = pills.get(v);
      if (!visible) { if (host) host.style.display = 'none'; continue; }
      if (!host) pills.set(v, (host = makePill(v)));
      host.style.display = '';
      host.style.transform = `translate(${Math.min(r.right, innerWidth) - 12}px, ${Math.max(r.top, 0) + 12}px)`;
    }
    for (const [v, host] of pills) if (!v.isConnected) { host.remove(); pills.delete(v); }
  }

  let queued = false;
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; place(); }); } };
  addEventListener('scroll', schedule, { capture: true, passive: true });
  addEventListener('resize', schedule);
  // Fullscreen players hide everything outside the fullscreen element, so move the pills in.
  document.addEventListener('fullscreenchange', () => {
    for (const host of pills.values()) (document.fullscreenElement || document.documentElement).append(host);
    schedule();
  });
  // Send one preview image for the popup cards: a video poster if there is one, else the page's share image.
  let sentThumb = '';
  function sendThumb() {
    const poster = [...document.querySelectorAll('video[poster]')].map((v) => v.poster).find((u) => u.startsWith('https://'));
    const og = document.querySelector('meta[property="og:image"], meta[name="twitter:image"]')?.content;
    const url = poster || (window === top ? og : '');
    if (!url || url === sentThumb) return;
    sentThumb = url;
    try { chrome.runtime.sendMessage({ type: 'thumb', url: new URL(url, location.href).href, poster: !!poster }).catch(() => {}); }
    catch { /* malformed og:image or extension reloaded */ }
  }

  // Players like Mux, Vimeo, Loom and YouTube load their stream only after you press play.
  // Their thumbnails, attributes and iframes are on the page earlier; the background decides which are videos.
  const seenMedia = new Set();
  let seenOn = location.href;
  function sendPageMedia() {
    // Sites like Skool switch lessons without reloading, and the tab's list is cleared then: send everything again.
    if (location.href !== seenOn) { seenOn = location.href; seenMedia.clear(); }
    const urls = [];
    for (const e of document.querySelectorAll('img[src*="mux.com"], video[poster*="mux.com"], source[src*="mux.com"]')) urls.push(e.src || e.poster);
    for (const e of document.querySelectorAll('[style*="image.mux.com"]')) {
      for (const m of e.getAttribute('style').matchAll(/url\(["']?([^"')]+)/g)) urls.push(m[1]);
    }
    for (const e of document.querySelectorAll('mux-player[playback-id], mux-video[playback-id]')) {
      const token = e.getAttribute('playback-token');
      urls.push(`https://stream.mux.com/${e.getAttribute('playback-id')}.m3u8` + (token ? `?token=${token}` : ''));
    }
    for (const f of document.querySelectorAll('iframe[src]')) urls.push(f.src);
    const fresh = urls.filter((u) => u && !seenMedia.has(u));
    if (!fresh.length) return;
    fresh.forEach((u) => seenMedia.add(u));
    try { chrome.runtime.sendMessage({ type: 'page-media', urls: fresh }).catch(() => {}); }
    catch { /* extension reloaded */ }
  }

  setInterval(() => { place(); sendThumb(); sendPageMedia(); }, 1000); // catches videos added later and layout changes
  place();
  sendThumb();
  sendPageMedia();
})();
