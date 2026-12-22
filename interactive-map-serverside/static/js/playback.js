// Rules for loading and playing the frames of an animation.
//
// The state of each frame is 'empty', 'loaded', or 'failed'. A frame that is
// loaded or failed is "settled".

const FRAMES_BEFORE_START = 10;

/** Playback can start when the next 10 frames are settled and one is good. */
export function canStart(states, from = 0) {
  const needed = Math.min(FRAMES_BEFORE_START, states.length);
  for (let i = 0; i < needed; i++) {
    if (states[(from + i) % states.length] === 'empty') return false;
  }
  return states.includes('loaded');
}

/** The next good frame after i, or null to wait for a frame to settle. */
export function nextPlayable(states, i) {
  for (let step = 1; step <= states.length; step++) {
    const next = (i + step) % states.length;
    if (states[next] === 'loaded') return next;
    if (states[next] === 'empty') return null;
  }
  return null;
}

/**
 * Load all frames, a few at a time.
 *
 * A browser opens about 6 connections to one server. With 4 for the frames,
 * the basemap and the point query can still get a reply.
 */
export function createFrameLoader({ count, load, onChange, concurrency = 4 }) {
  const states = Array(count).fill('empty');
  const blobs = Array(count).fill(null);
  const controller = new AbortController();
  const { signal } = controller;
  let queue = [];

  async function loadNext() {
    if (signal.aborted || !queue.length) return;
    const i = queue.shift();
    let blob = null;
    try {
      blob = await load(i, signal);
    } catch {
      // The state shows the failure. The other frames continue.
    }
    if (signal.aborted) return;
    blobs[i] = blob;
    states[i] = blob ? 'loaded' : 'failed';
    onChange(i);
    loadNext();
  }

  return {
    states,
    blobs,
    /** Load from one frame to the end, then the frames before it. */
    start(from) {
      queue = Array.from({ length: count }, (_, i) => (from + i) % count);
      for (let i = 0; i < concurrency; i++) loadNext();
    },
    cancel: () => controller.abort(),
  };
}
