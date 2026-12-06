import assert from 'node:assert/strict';
import { audioFor, parsePlaylist } from './hls.js';

const media = parsePlaylist('#EXTM3U\n#EXTINF:3,\nts/1.ts\n#EXTINF:3,\nhttps://cdn.y.com/2.ts\n#EXT-X-ENDLIST\n', 'https://cdn.x.com/v/p.m3u8');
assert.deepEqual(media.segments, ['https://cdn.x.com/v/ts/1.ts', 'https://cdn.y.com/2.ts']);
assert.equal(media.encrypted, false);

const master = parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=1,BANDWIDTH=5000000\nhi.m3u8\n', 'https://cdn.x.com/m.m3u8');
assert.deepEqual(master.variants, [{ url: 'https://cdn.x.com/low.m3u8', bandwidth: 800000, audio: null }, { url: 'https://cdn.x.com/hi.m3u8', bandwidth: 5000000, audio: null }]);
assert.deepEqual(master.segments, []);

assert.equal(parsePlaylist('#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:3,\na.ts', 'https://x.com/').encrypted, true);
assert.equal(parsePlaylist('#EXT-X-MAP:URI="init.mp4"\n#EXTINF:3,\na.m4s', 'https://x.com/d/').init, 'https://x.com/d/init.mp4');
assert.equal(parsePlaylist('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="aud.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nv.m3u8', 'https://x.com/').separateAudio, true);
assert.equal(parsePlaylist('#EXT-X-TARGETDURATION:6\n#EXTINF:6,\na.ts', 'https://x.com/').targetDuration, 6);

// Separate audio (Skool/Mux): pick the variant's audio group, preferring DEFAULT=YES; quoted commas stay in values.
const sep = parsePlaylist([
  '#EXTM3U',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",DEFAULT=NO,URI="a/en2.m3u8"',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Main",DEFAULT=YES,URI="a/main.m3u8"',
  '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="other",DEFAULT=YES,URI="b/x.m3u8"',
  '#EXT-X-STREAM-INF:BANDWIDTH=2000000,CODECS="avc1.640020,mp4a.40.2",AUDIO="aud"',
  'v/720.m3u8',
].join('\n'), 'https://s.video.skool.com/m.m3u8');
assert.equal(sep.variants[0].audio, 'aud');
assert.equal(audioFor(sep, sep.variants[0]), 'https://s.video.skool.com/a/main.m3u8');
assert.equal(audioFor(sep, { audio: null }), null);
// An audio group without URIs means the audio is inside the video stream.
const muxed = parsePlaylist('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="x"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nv.m3u8', 'https://x.com/');
assert.equal(muxed.separateAudio, false);
assert.equal(audioFor(muxed, muxed.variants[0]), null);
assert.equal(parsePlaylist('#EXTINF:3,\n#EXT-X-BYTERANGE:1000@0\nall.ts', 'https://x.com/').byteRange, true);
assert.equal(parsePlaylist('#EXT-X-MAP:URI="i.mp4",BYTERANGE="700@0"\n#EXTINF:3,\na.m4s', 'https://x.com/').byteRange, true);
console.log('hls: all tests passed');
