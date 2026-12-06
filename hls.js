// Parses an HLS playlist. Master playlists fill `variants`; media playlists fill `segments`.
export function parsePlaylist(text, base) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const abs = (u) => new URL(u, base).href;
  const pl = { variants: [], segments: [], init: null, encrypted: false, separateAudio: false, targetDuration: 0 };
  lines.forEach((l, i) => {
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      const uri = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
      pl.variants.push({ url: abs(uri), bandwidth: +(l.match(/[:,]BANDWIDTH=(\d+)/)?.[1] || 0) });
    } else if (l.startsWith('#EXT-X-MEDIA') && /TYPE=AUDIO/.test(l) && /URI=/.test(l)) pl.separateAudio = true;
    else if (l.startsWith('#EXT-X-KEY') && !/METHOD=NONE/.test(l)) pl.encrypted = true;
    else if (l.startsWith('#EXT-X-TARGETDURATION')) pl.targetDuration = +l.split(':')[1];
    else if (l.startsWith('#EXT-X-MAP')) pl.init = abs(l.match(/URI="([^"]+)"/)[1]);
    else if (l && !l.startsWith('#') && !pl.variants.length) pl.segments.push(abs(l));
  });
  return pl;
}
