// Rules for loading and playing the frames of an animation.
//
// The state of each frame is 'empty', 'loaded', or 'failed'. A frame that is
// loaded or failed is "settled".

const FRAMES_BEFORE_START = 10;
const RETRY_WAITS = [500, 1000, 2000]; // In milliseconds, one for each retry.
const TEMPORARY = [408, 429]; // Request timeout, and too many requests.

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
 *
 * A frame that fails loads again, up to 3 times. It stays 'empty' until then,
 * and the other frames continue during the wait.
 */
export function createFrameLoader({ count, load, onChange, concurrency = 4 }) {
  const states = Array(count).fill('empty');
  const blobs = Array(count).fill(null);
  const retries = Array(count).fill(0);
  const controller = new AbortController();
  const { signal } = controller;
  let queue = [];
  let active = 0;

  function loadMore() {
    while (!signal.aborted && active < concurrency && queue.length) loadFrame(queue.shift());
  }

  async function loadFrame(i) {
    active++;
    let blob = null;
    let again = false;
    try {
      blob = await load(i, signal);
    } catch (error) {
      // Most 4xx statuses mean that the same request will always fail.
      const refused = error.status >= 400 && error.status < 500 && !TEMPORARY.includes(error.status);
      again = !refused && retries[i] < RETRY_WAITS.length;
    }
    active--;
    if (signal.aborted) return;

    if (again) {
      setTimeout(() => {
        queue.unshift(i);
        loadMore();
      }, RETRY_WAITS[retries[i]++]);
    } else {
      blobs[i] = blob;
      states[i] = blob ? 'loaded' : 'failed';
      onChange(i);
    }
    loadMore();
  }

  return {
    states,
    blobs,
    /** Load from one frame to the end, then the frames before it. */
    start(from) {
      queue = Array.from({ length: count }, (_, i) => (from + i) % count);
      loadMore();
    },
    cancel: () => controller.abort(),
  };
}
