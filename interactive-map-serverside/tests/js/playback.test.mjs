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

/** A loader in which the first tries of some frames fail. */
function failingLoader(failures, { count = 3, status = 502 } = {}) {
  const calls = [];
  const changed = [];
  const loader = createFrameLoader({
    count,
    load: async (i) => {
      calls.push(i);
      const tries = calls.filter((n) => n === i).length;
      if (tries <= (failures[i] ?? 0)) throw Object.assign(new Error('failed'), { status });
      return `blob ${i}`;
    },
    onChange: (i) => changed.push(i),
  });
  return { calls, changed, loader };
}

async function pass(t, ms) {
  t.mock.timers.tick(ms);
  await tick();
}

test('a frame that fails loads again after 0.5, 1, and 2 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, changed, loader } = failingLoader({ 1: 3 });
  loader.start(0);
  await tick();
  assert.deepEqual(calls, [0, 1, 2]);
  assert.deepEqual(loader.states, states('L.L'));
  for (const [wait, total] of [[500, 4], [1000, 5], [2000, 6]]) {
    await pass(t, wait - 1);
    assert.equal(calls.length, total - 1);
    await pass(t, 1);
    assert.equal(calls.length, total);
  }
  assert.deepEqual(loader.states, states('LLL'));
  assert.deepEqual(changed, [0, 2, 1]);
});

test('a frame fails after 3 retries, and only that frame', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, changed, loader } = failingLoader({ 1: 99 });
  loader.start(0);
  await tick();
  for (const wait of [500, 1000, 2000, 60000]) await pass(t, wait);
  assert.equal(calls.filter((i) => i === 1).length, 4);
  assert.deepEqual(loader.states, states('LFL'));
  assert.deepEqual(changed, [0, 2, 1]);
});

test('a refused request (4xx) is not sent again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, loader } = failingLoader({ 1: 99 }, { status: 404 });
  loader.start(0);
  await tick();
  await pass(t, 60000);
  assert.deepEqual(calls, [0, 1, 2]);
  assert.deepEqual(loader.states, states('LFL'));
});

for (const status of [408, 429, 502, undefined]) {
  test(`a temporary failure (${status ?? 'no answer'}) is sent again`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { calls, loader } = failingLoader({ 1: 1 }, { status });
    loader.start(0);
    await tick();
    await pass(t, 500);
    assert.deepEqual(calls, [0, 1, 2, 1]);
    assert.deepEqual(loader.states, states('LLL'));
  });
}

test('other frames load while failed frames wait', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { loader } = failingLoader({ 0: 1, 1: 1, 2: 1, 3: 1 }, { count: 9 });
  loader.start(0);
  await tick();
  assert.deepEqual(loader.states, states('....LLLLL'));
  await pass(t, 500);
  assert.deepEqual(loader.states, states('LLLLLLLLL'));
});

test('retries also keep the limit of 4 requests at once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, load } = fakeLoads();
  createFrameLoader({ count: 12, load, onChange() {} }).start(0);
  for (let i = 0; i < 4; i++) calls[i].reject(new Error('502'));
  await tick();
  assert.equal(calls.length, 8);
  await pass(t, 500);
  assert.equal(calls.length, 8);
  calls[4].resolve();
  await tick();
  assert.equal(calls.length, 9);
  assert.ok(calls[8].index < 4); // A retry goes before new frames.
});

test('a cancel stops the retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { calls, loader } = failingLoader({ 1: 99 });
  loader.start(0);
  await tick();
  loader.cancel();
  await pass(t, 60000);
  assert.equal(calls.length, 3);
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
