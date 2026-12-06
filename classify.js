// Returns 'file' | 'hls' | 'dash' | null for a network response.
export function classify(url, type = '') {
  if (!/^https?:/.test(url)) return null;
  const path = new URL(url).pathname.toLowerCase();
  type = type.toLowerCase();
  // Stream segments are useless alone; the playlist (m3u8/mpd) is what you want.
  if (/\.(ts|m4s|m4a|aac|vtt)$/.test(path) || type.includes('mp2t')) return null;
  if (path.endsWith('.m3u8') || type.includes('mpegurl')) return 'hls';
  if (path.endsWith('.mpd') || type.includes('dash+xml')) return 'dash';
  if (/\.(mp4|webm|mov|mkv|m4v)$/.test(path) || type.startsWith('video/')) return 'file';
  return null;
}

// Windows-safe file name from a page title.
export const safeName = (title) => (title || 'video').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim().slice(0, 120) || 'video';

// Which captured media to save when the user clicks the button on a <video>.
export function pickBest(list, src = '') {
  if (classify(src) === 'file') return { url: src, kind: 'file', size: 0 };
  return list.find((m) => m.kind === 'hls')
    || list.filter((m) => m.kind === 'file').sort((a, b) => b.size - a.size)[0]
    || list[0] || null;
}

// Turns a URL seen in the page itself (thumbnail, poster, player attribute, iframe) into a media item,
// so videos show up before the user presses play. Returns null if it isn't a known player.
const EMBED = /^(?:www\.)?(?:youtube\.com|youtube-nocookie\.com|player\.vimeo\.com|loom\.com|fast\.wistia\.(?:net|com)|[\w-]+\.wistia\.com|iframe\.mediadelivery\.net)$/;
export function fromPage(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  // Mux names the playback ID in its thumbnail URL. Signed (token) thumbnails can't be turned into a stream URL.
  const mux = u.hostname === 'image.mux.com' && u.pathname.match(/^\/([A-Za-z0-9]+)\//);
  if (mux) return u.searchParams.has('token') ? null : { url: `https://stream.mux.com/${mux[1]}.m3u8`, kind: 'hls', size: 0, guess: true };
  if (u.hostname === 'stream.mux.com' && /^\/[A-Za-z0-9]+\.m3u8$/.test(u.pathname)) return { url: u.href, kind: 'hls', size: 0, guess: true };
  if (EMBED.test(u.hostname) && /\/(embed|video|share|medias)\//.test(u.pathname)) return { url: u.href, kind: 'embed', size: 0, guess: true };
  return null;
}
