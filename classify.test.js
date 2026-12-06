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

import { fromPage } from './classify.js';
assert.deepEqual(fromPage('https://image.mux.com/AbC123xyz/thumbnail.webp?time=3'), { url: 'https://stream.mux.com/AbC123xyz.m3u8', kind: 'hls', size: 0, guess: true });
assert.equal(fromPage('https://image.mux.com/AbC123xyz/thumbnail.jpg?token=eyJ'), null);
assert.equal(fromPage('https://stream.mux.com/AbC123xyz.m3u8?token=t').kind, 'hls');
assert.equal(fromPage('https://player.vimeo.com/video/123456?h=abc').kind, 'embed');
assert.equal(fromPage('https://www.loom.com/embed/0a1b2c').kind, 'embed');
assert.equal(fromPage('https://www.youtube.com/embed/dQw4w9WgXcQ').kind, 'embed');
assert.equal(fromPage('https://iframe.mediadelivery.net/embed/1/abc').kind, 'embed');
assert.equal(fromPage('https://js.stripe.com/v3/embed/x'), null);
assert.equal(fromPage('https://www.youtube.com/watch?v=x'), null);
assert.equal(fromPage('http://player.vimeo.com/video/1'), null);
assert.equal(fromPage('not a url'), null);
console.log('fromPage: all tests passed');
