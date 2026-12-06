// Joins the separate video and audio tracks of an HLS stream into one MP4 file.
// Each track arrives as fragmented MP4: an init segment (ftyp + moov) and media segments (moof + mdat).
// The result is one fragmented MP4 holding both tracks: a merged moov, then the fragments of both tracks
// in time order, so players read audio and video together.

const view = (u8) => new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
const fourcc = (u8, p) => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u32 = (n) => { const b = new Uint8Array(4); view(b).setUint32(0, n); return b; };

// Lists the boxes between start and end as { type, start, end, body } (body = first byte after the header).
export function boxes(u8, start = 0, end = u8.length) {
  const dv = view(u8);
  const list = [];
  for (let p = start; p + 8 <= end;) {
    let size = dv.getUint32(p);
    let header = 8;
    if (size === 1) { size = Number(dv.getBigUint64(p + 8)); header = 16; }
    else if (size === 0) size = end - p;
    if (size < header || p + size > end) throw new Error('The stream has damaged MP4 data.');
    list.push({ type: fourcc(u8, p + 4), start: p, end: p + size, body: p + header });
    p += size;
  }
  return list;
}
const children = (u8, parent, type) => boxes(u8, parent.body, parent.end).filter((b) => b.type === type);
const child = (u8, parent, type) => children(u8, parent, type)[0];

function box(type, parts) {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  view(out).setUint32(0, size);
  out.set(ascii(type), 4);
  let p = 8;
  for (const part of parts) { out.set(part, p); p += part.length; }
  return out;
}

// Full boxes start with a version byte; version 1 uses 64-bit times.
const timescaleOf = (u8, b) => view(u8).getUint32(b.body + (u8[b.body] === 1 ? 20 : 12)); // mvhd and mdhd

function scale(dv, pos, wide, from, to) {
  const v = wide ? dv.getBigUint64(pos) : BigInt(dv.getUint32(pos));
  if (v === 0n || (!wide && v === 0xffffffffn) || (wide && v === 0xffffffffffffffffn)) return; // 0 / all-ones = unknown
  const scaled = (v * BigInt(to)) / BigInt(from);
  if (wide) dv.setBigUint64(pos, scaled); else dv.setUint32(pos, Number(scaled & 0xffffffffn));
}

// tkhd and elst durations count in the movie's timescale, which can differ between the two init segments.
function rescaleTrak(trak, from, to) {
  if (from === to) return;
  const dv = view(trak);
  const top = boxes(trak)[0];
  const tkhd = child(trak, top, 'tkhd');
  const v1 = trak[tkhd.body] === 1;
  scale(dv, tkhd.body + (v1 ? 28 : 20), v1, from, to);
  const edts = child(trak, top, 'edts');
  const elst = edts && child(trak, edts, 'elst');
  if (!elst) return;
  const wide = trak[elst.body] === 1;
  const count = dv.getUint32(elst.body + 4);
  for (let i = 0, p = elst.body + 8; i < count; i++, p += wide ? 20 : 12) scale(dv, p, wide, from, to);
}

// DRM shows as a pssh box in moov, or as encrypted sample entries (encv/enca) in a track's stsd.
function isProtected(init, moov) {
  if (children(init, moov, 'pssh').length) return true;
  return children(init, moov, 'trak').some((trak) => {
    const stbl = ['mdia', 'minf', 'stbl'].reduce((b, t) => b && child(init, b, t), trak);
    const stsd = stbl && child(init, stbl, 'stsd');
    return !!stsd && boxes(init, stsd.body + 8, stsd.end).some((e) => e.type === 'encv' || e.type === 'enca');
  });
}

function joinInits(inits) {
  const maps = [];
  const tracks = new Map(); // new track id -> { trak bytes, media timescale, trex defaults }
  let mvhd, movieScale;
  let nextId = 1;

  inits.forEach((init, n) => {
    const moov = boxes(init).find((b) => b.type === 'moov');
    if (!moov) throw new Error('A stream is missing its MP4 header.');
    if (isProtected(init, moov)) throw new Error('This stream is DRM-protected, so it can\'t be saved.');
    const myMvhd = child(init, moov, 'mvhd');
    const myScale = timescaleOf(init, myMvhd);
    if (n === 0) {
      mvhd = init.slice(myMvhd.start, myMvhd.end);
      movieScale = myScale;
    }

    const map = new Map(); // track id in this stream -> track id in the joined file
    for (const t of children(init, moov, 'trak')) {
      const trak = init.slice(t.start, t.end);
      const top = boxes(trak)[0];
      const tkhd = child(trak, top, 'tkhd');
      const idPos = tkhd.body + (trak[tkhd.body] === 1 ? 20 : 12);
      map.set(view(trak).getUint32(idPos), nextId);
      view(trak).setUint32(idPos, nextId);
      const mdhd = child(trak, child(trak, top, 'mdia'), 'mdhd');
      rescaleTrak(trak, myScale, movieScale);
      tracks.set(nextId, { trak, timescale: timescaleOf(trak, mdhd), duration: 0, end: 0 });
      nextId++;
    }

    const mvex = child(init, moov, 'mvex');
    for (const x of mvex ? children(init, mvex, 'trex') : []) {
      const trex = init.slice(x.start, x.end);
      const id = map.get(view(trex).getUint32(12));
      if (id) { view(trex).setUint32(12, id); tracks.get(id).trex = trex; }
    }
    maps.push(map);
  });

  // Every track in a fragmented file needs a trex; add a default one where a stream had none.
  for (const [id, t] of tracks) t.trex ||= box('trex', [u32(0), u32(id), u32(1), u32(0), u32(0), u32(0)]);
  view(mvhd).setUint32(mvhd.length - 4, nextId); // next_track_ID is mvhd's last field
  return { mvhd, movieScale, tracks, maps };
}

// Writes the durations. In a fragmented MP4, mvhd/tkhd/mdhd count only samples stored in moov itself (none here);
// players add the fragments on top, so those must be 0. The whole length goes in mehd. Streams often leave them
// "unknown" (all ones) instead, which QuickTime adds to the real length (mux.js output showed as 27 hours).
function header({ mvhd, movieScale, tracks }) {
  const toMovie = (t) => Math.round((t.end / t.timescale) * movieScale);
  const movieDuration = Math.max(...[...tracks.values()].map(toMovie));
  const setDuration = (u8, b, value, v1Offset, v0Offset) => {
    const dv = view(u8);
    if (u8[b.body] === 1) dv.setBigUint64(b.body + v1Offset, BigInt(value));
    else dv.setUint32(b.body + v0Offset, Math.min(value, 0xfffffffe));
  };
  setDuration(mvhd, boxes(mvhd)[0], 0, 24, 16);
  for (const t of tracks.values()) {
    const top = boxes(t.trak)[0];
    setDuration(t.trak, child(t.trak, top, 'tkhd'), 0, 28, 20);
    setDuration(t.trak, child(t.trak, child(t.trak, top, 'mdia'), 'mdhd'), 0, 24, 16);
  }
  const mehd = box('mehd', [u32(0x01000000), new Uint8Array(8)]); // version 1: 64-bit duration
  view(mehd).setBigUint64(12, BigInt(movieDuration));
  const ftyp = box('ftyp', [ascii('isom'), u32(512), ascii('isom'), ascii('iso6'), ascii('mp41')]);
  const moov = box('moov', [mvhd, ...[...tracks.values()].map((t) => t.trak), box('mvex', [mehd, ...[...tracks.values()].map((t) => t.trex)])]);
  const head = new Uint8Array(ftyp.length + moov.length);
  head.set(ftyp);
  head.set(moov, ftyp.length);
  return head;
}

// Sum of a traf's sample durations, from trun, else tfhd's default, else trex's default.
function trafDuration(u8, traf, tfhd, trex) {
  const dv = view(u8);
  const tf = dv.getUint32(tfhd.body) & 0xffffff;
  let p = tfhd.body + 8 + (tf & 1 ? 8 : 0) + (tf & 2 ? 4 : 0);
  const fallback = tf & 8 ? dv.getUint32(p) : view(trex).getUint32(20);
  let total = 0;
  for (const trun of children(u8, traf, 'trun')) {
    const f = dv.getUint32(trun.body) & 0xffffff;
    const count = dv.getUint32(trun.body + 4);
    if (!(f & 0x100)) { total += count * fallback; continue; }
    const stride = 4 * [0x100, 0x200, 0x400, 0x800].filter((bit) => f & bit).length;
    let q = trun.body + 8 + (f & 1 ? 4 : 0) + (f & 4 ? 4 : 0);
    for (let i = 0; i < count; i++, q += stride) total += dv.getUint32(q);
  }
  return total;
}

// Boxes that start a new segment or index the old file; they end a fragment and aren't copied.
const BREAK = new Set(['moof', 'styp', 'sidx', 'ssix', 'mfra', 'prft', 'emsg']);

// Splits a media segment into fragments (a moof and the mdat after it) and renumbers their track ids.
function fragments(seg, map, tracks) {
  const top = boxes(seg);
  const out = [];
  top.forEach((b, i) => {
    if (b.type !== 'moof') return;
    let end = b.end;
    for (let j = i + 1; j < top.length && !BREAK.has(top[j].type); j++) end = top[j].end;
    const bytes = seg.slice(b.start, end);
    const dv = view(bytes);
    const moof = boxes(bytes)[0];
    const frag = { bytes, from: b.start, seq: null, times: [], lengths: [], bases: [] };
    const mfhd = child(bytes, moof, 'mfhd');
    if (mfhd) frag.seq = mfhd.body + 4;
    for (const traf of children(bytes, moof, 'traf')) {
      const tfhd = child(bytes, traf, 'tfhd');
      const flags = dv.getUint32(tfhd.body) & 0xffffff;
      const id = map.get(dv.getUint32(tfhd.body + 4)) ?? (map.size === 1 ? [...map.values()][0] : undefined);
      if (!id) throw new Error('A stream fragment belongs to an unknown track.');
      dv.setUint32(tfhd.body + 4, id);
      if (flags & 1) frag.bases.push(tfhd.body + 8); // absolute base_data_offset: fixed when the fragment moves
      const length = trafDuration(bytes, traf, tfhd, tracks.get(id).trex);
      frag.lengths.push({ id, length });
      const tfdt = child(bytes, traf, 'tfdt');
      if (tfdt) {
        const v1 = bytes[tfdt.body] === 1;
        frag.times.push({ pos: tfdt.body + 4, v1, id, length, value: v1 ? dv.getBigUint64(tfdt.body + 4) : BigInt(dv.getUint32(tfdt.body + 4)) });
      }
    }
    out.push(frag);
  });
  return out;
}

// streams: [{ init: Uint8Array, segments: Uint8Array[] }, ...] — one stream, or video and audio as separate streams.
// Returns the parts of one MP4 file, for a Blob.
export function joinTracks(streams) {
  const joined = joinInits(streams.map((t) => t.init));
  const { maps, tracks } = joined;
  const frags = streams.map((t, n) => t.segments.flatMap((s) => fragments(s, maps[n], tracks)));
  if (frags.some((list) => !list.length)) throw new Error('A stream had no video or audio data.');
  const seconds = (t) => Number(t.value) / tracks.get(t.id).timescale;
  const timed = frags.every((list) => list.every((f) => f.times.length));

  if (timed) {
    // Start the file at 0 but keep the streams' offset from each other: that offset is the audio/video sync.
    // Streams more than 5 s apart aren't on the same timeline, so each of those starts at 0 instead.
    const starts = frags.map((list) => Math.min(...list.flatMap((f) => f.times.map(seconds))));
    const shared = Math.max(...starts) - Math.min(...starts) < 5;
    frags.forEach((list, n) => {
      const shift = shared ? Math.min(...starts) : starts[n];
      for (const f of list) {
        const dv = view(f.bytes);
        for (const t of f.times) {
          let v = t.value - BigInt(Math.round(shift * tracks.get(t.id).timescale));
          if (v < 0n) v = 0n;
          t.value = v;
          if (t.v1) dv.setBigUint64(t.pos, v); else dv.setUint32(t.pos, Number(v));
          const track = tracks.get(t.id);
          track.end = Math.max(track.end, Number(v) + t.length);
        }
      }
    });
  } else {
    for (const list of frags) for (const f of list) for (const l of f.lengths) tracks.get(l.id).end += l.length;
  }

  const order = frags.flatMap((list, n) => list.map((f, i) => ({
    f, n, at: timed ? Math.min(...f.times.map(seconds)) : i / list.length,
  })));
  order.sort((a, b) => a.at - b.at || a.n - b.n);

  const head = header(joined);
  const parts = [head];
  let pos = head.length;
  order.forEach(({ f }, i) => {
    const dv = view(f.bytes);
    if (f.seq != null) dv.setUint32(f.seq, i + 1);
    for (const p of f.bases) dv.setBigUint64(p, dv.getBigUint64(p) + BigInt(pos - f.from));
    parts.push(f.bytes);
    pos += f.bytes.length;
  });
  return parts;
}
