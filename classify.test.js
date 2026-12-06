import assert from 'node:assert/strict';
import { classify } from './classify.js';
assert.equal(classify('https://cdn.x.com/a/lesson1.mp4?token=1'), 'file');
assert.equal(classify('https://cdn.x.com/play', 'video/webm'), 'file');
assert.equal(classify('https://cdn.x.com/master.m3u8'), 'hls');
assert.equal(classify('https://cdn.x.com/pl', 'application/vnd.apple.mpegURL'), 'hls');
assert.equal(classify('https://cdn.x.com/manifest.mpd'), 'dash');
assert.equal(classify('https://cdn.x.com/seg_001.ts', 'video/mp2t'), null);
assert.equal(classify('https://cdn.x.com/chunk-5.m4s', 'video/mp4'), null);
assert.equal(classify('https://x.com/app.js', 'text/javascript'), null);
assert.equal(classify('blob:https://x.com/abc'), null);
console.log('classify: all tests passed');

import { pickBest, safeName } from './classify.js';
const list = [
  { url: 'https://a/small.mp4', kind: 'file', size: 10 },
  { url: 'https://a/m.m3u8', kind: 'hls', size: 0 },
  { url: 'https://a/big.mp4', kind: 'file', size: 99 },
];
assert.equal(pickBest(list, 'https://a/direct.mp4').url, 'https://a/direct.mp4');
assert.equal(pickBest(list, 'blob:https://a/x').kind, 'hls');
assert.equal(pickBest(list.filter((m) => m.kind === 'file')).url, 'https://a/big.mp4');
assert.equal(pickBest([{ url: 'https://a/x.mpd', kind: 'dash' }]).kind, 'dash');
assert.equal(pickBest([]), null);
assert.equal(safeName('Start Here: Sales | $100M?'), 'Start Here_ Sales _ $100M_');
assert.equal(safeName(''), 'video');
assert.equal(safeName('a\\b'), 'a_b');
console.log('pickBest/safeName: all tests passed');
