import assert from 'node:assert/strict';
import { parsePlaylist } from './hls.js';

const media = parsePlaylist('#EXTM3U\n#EXTINF:3,\nts/1.ts\n#EXTINF:3,\nhttps://cdn.y.com/2.ts\n#EXT-X-ENDLIST\n', 'https://cdn.x.com/v/p.m3u8');
assert.deepEqual(media.segments, ['https://cdn.x.com/v/ts/1.ts', 'https://cdn.y.com/2.ts']);
assert.equal(media.encrypted, false);

const master = parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=1,BANDWIDTH=5000000\nhi.m3u8\n', 'https://cdn.x.com/m.m3u8');
assert.deepEqual(master.variants, [{ url: 'https://cdn.x.com/low.m3u8', bandwidth: 800000 }, { url: 'https://cdn.x.com/hi.m3u8', bandwidth: 5000000 }]);
assert.deepEqual(master.segments, []);

assert.equal(parsePlaylist('#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:3,\na.ts', 'https://x.com/').encrypted, true);
assert.equal(parsePlaylist('#EXT-X-MAP:URI="init.mp4"\n#EXTINF:3,\na.m4s', 'https://x.com/d/').init, 'https://x.com/d/init.mp4');
assert.equal(parsePlaylist('#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="aud.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nv.m3u8', 'https://x.com/').separateAudio, true);
console.log('hls: all tests passed');
assert.equal(parsePlaylist('#EXT-X-TARGETDURATION:6\n#EXTINF:6,\na.ts', 'https://x.com/').targetDuration, 6);
