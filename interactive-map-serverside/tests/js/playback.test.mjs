import test from 'node:test';
import assert from 'node:assert/strict';
import { canStart, createFrameLoader, nextPlayable } from '../../static/js/playback.js';

const states = (text) => [...text].map((c) => ({ L: 'loaded', F: 'failed', '.': 'empty' })[c]);
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('playback can start when the first 10 frames are settled', () => {
  assert.equal(canStart(states('LLLLFLLLLL..........')), true);
  assert.equal(canStart(states('LLL')), true);
  assert.equal(canStart(states('FFL')), true);
  assert.equal(canStart(states('LLLLLLLLL.LLLL')), false);
  assert.equal(canStart(states('FFFFFFFFFF')), false);
  assert.equal(canStart(states('')), false);
});

test('playback can start from the current frame, and go past the end', () => {
  assert.equal(canStart(states('....LLLLLLLLLL..'), 4), true);
  assert.equal(canStart(states('LLLLL.......LLLLL'), 12), true);
  assert.equal(canStart(states('LLLL........LLLLL'), 12), false);
});

test('the next frame skips failures, repeats, and waits', () => {
  assert.equal(nextPlayable(states('LFFL'), 0), 3);
  assert.equal(nextPlayable(states('LFFL'), 3), 0);
  assert.equal(nextPlayable(states('L.L'), 0), null);
});

test('a very short loop stays on its one good frame', () => {
  assert.equal(nextPlayable(states('L'), 0), 0);
  assert.equal(nextPlayable(states('FLF'), 1), 1);
  assert.equal(nextPlayable(states('FFF'), 0), null);
});

function fakeLoads() {
  const calls = [];
  const load = (index, signal) => new Promise((resolve, reject) => {
    calls.push({ index, signal, resolve: () => resolve(`blob ${index}`), reject });
  });
  return { calls, load };
}

test('at most 4 frames load at once, from the current frame', async () => {
  const { calls, load } = fakeLoads();
  const changed = [];
  const loader = createFrameLoader({ count: 7, load, onChange: (i) => changed.push(i) });
  loader.start(5);
  assert.deepEqual(calls.map((c) => c.index), [5, 6, 0, 1]);
  calls[0].resolve();
  await tick();
  assert.deepEqual(calls.map((c) => c.index), [5, 6, 0, 1, 2]);
  for (let i = 0; i < 7; i++) { calls[i].resolve(); await tick(); }
  assert.deepEqual(loader.states, states('LLLLLLL'));
  assert.equal(loader.blobs[3], 'blob 3');
  assert.equal(changed.length, 7);
});

test('one failure marks one frame', async () => {
  const { calls, load } = fakeLoads();
  const loader = createFrameLoader({ count: 3, load, onChange() {} });
  loader.start(0);
  calls[1].reject(new Error('502'));
  calls[0].resolve();
  calls[2].resolve();
  await tick();
  assert.deepEqual(loader.states, states('LFL'));
});

test('nothing changes after a cancel', async () => {
  const { calls, load } = fakeLoads();
  let changes = 0;
  const loader = createFrameLoader({ count: 9, load, onChange: () => changes++ });
  loader.start(0);
  loader.cancel();
  assert.ok(calls.every((c) => c.signal.aborted));
  calls[0].resolve();
  calls[1].reject(new Error('aborted'));
  await tick();
  assert.equal(changes, 0);
  assert.equal(calls.length, 4);
  assert.deepEqual(loader.states, states('.........'));
});
