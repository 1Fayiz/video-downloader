// Reads an HLS attribute list: KEY=value,KEY="quoted, may hold commas".
export function attrs(line) {
  const out = {};
  for (const m of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) out[m[1]] = m[2].replace(/^"|"$/g, '');
  return out;
}

// Parses an HLS playlist. Master playlists fill `variants` (and `audio` when audio is a separate stream);
// media playlists fill `segments`.
export function parsePlaylist(text, base) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const abs = (u) => new URL(u, base).href;
  const pl = { variants: [], audio: [], segments: [], init: null, encrypted: false, separateAudio: false, byteRange: false, targetDuration: 0 };
  lines.forEach((l, i) => {
    if (l.startsWith('#EXT-X-STREAM-INF')) {
      const a = attrs(l);
      const uri = lines.slice(i + 1).find((x) => x && !x.startsWith('#'));
      pl.variants.push({ url: abs(uri), bandwidth: +(a.BANDWIDTH || 0), audio: a.AUDIO || null });
    } else if (l.startsWith('#EXT-X-MEDIA:')) {
      const a = attrs(l);
      // Without a URI the audio is inside the video stream.
      if (a.TYPE === 'AUDIO' && a.URI) {
        pl.audio.push({ url: abs(a.URI), group: a['GROUP-ID'] || '', isDefault: a.DEFAULT === 'YES' });
        pl.separateAudio = true;
      }
    } else if (l.startsWith('#EXT-X-KEY') && !/METHOD=NONE/.test(l)) pl.encrypted = true;
    else if (l.startsWith('#EXT-X-TARGETDURATION')) pl.targetDuration = +l.split(':')[1];
    else if (l.startsWith('#EXT-X-BYTERANGE')) pl.byteRange = true;
    else if (l.startsWith('#EXT-X-MAP')) {
      const a = attrs(l);
      pl.init = abs(a.URI);
      if (a.BYTERANGE) pl.byteRange = true;
    } else if (l && !l.startsWith('#') && !pl.variants.length) pl.segments.push(abs(l));
  });
  return pl;
}

// The separate audio stream that goes with a variant, or null when its audio is inside the video stream.
export function audioFor(pl, variant) {
  if (!variant.audio) return null;
  const group = pl.audio.filter((a) => a.group === variant.audio);
  return (group.find((a) => a.isDefault) || group[0])?.url || null;
}
