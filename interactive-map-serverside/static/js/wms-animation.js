// Animation: one WMS image for each instance.
//
// WMS gives one image for the full view. It is the best choice for a loop:
// one request for each frame, and a frame is never half complete.
//
// The images stay compressed in memory. Only the current frame and the next
// few are decoded, because 12 hours of lightning has about 720 frames.

import { weatherBeforeId } from './basemap.js';
import { viewGeometry } from './geometry.js';
import { canStart, createFrameLoader, nextPlayable } from './playback.js';
import { decodeIndexes, recolor } from './recolor.js';

const ID = 'weather-animation';
const FRAMES_AHEAD = 4;
const WAIT_AFTER_MOVE = 500;

/**
 * `getTable` gives the colors for Grayscale. `onChange` gets
 * { index, times, states, playing, waiting, failed, onMap, crossesAntimeridian }.
 * `onMap` is false while the wanted frame loads.
 */
export function createAnimation(map, { getTable, isStyleReady, onChange }) {
  let request = null; // { product, config, times, grayscale }
  let view = null;
  let loader = null;
  let canvas = null; // The frame on the map.
  let index = 0; // The frame that the user wants to see.
  let shown = null; // The frame on the map, or null in a new view.
  let decoded = new Map();

  let playing = false;
  let started = false;
  let waiting = false;
  let fps = 10;
  let lastDraw = 0;
  let timer = null;

  let moveTimer = null;
  let moving = false;

  function report() {
    if (!request) return;
    const states = loader?.states ?? request.times.map(() => 'empty');
    onChange({
      index,
      times: request.times,
      states,
      playing,
      waiting: playing && (waiting || moving),
      failed: states.filter((state) => state === 'failed').length,
      onMap: shown === index || !states.includes('empty') || view?.crossesAntimeridian === true,
      crossesAntimeridian: view?.crossesAntimeridian ?? false,
    });
  }

  // --- Load -----------------------------------------------------------------

  function imageUrl(i) {
    const { product, config, times, grayscale } = request;
    const query = new URLSearchParams({
      time: times[i],
      bbox: view.bbox,
      width: view.width,
      height: view.height,
      grayscale: grayscale ? 1 : 0,
    });
    return `/api/wms/${product}/${config}?${query}`;
  }

  /** Load every frame for the present map view, with this frame first. */
  function loadView() {
    loader?.cancel();
    forgetDecoded(() => false);
    const bounds = map.getBounds();
    view = viewGeometry({
      west: bounds.getWest(),
      east: bounds.getEast(),
      south: bounds.getSouth(),
      north: bounds.getNorth(),
      clientWidth: map.getContainer().clientWidth,
    });
    shown = null;
    started = false;
    if (!view) return;

    loader = createFrameLoader({
      count: request.times.length,
      load: async (i, signal) => {
        const response = await fetch(imageUrl(i), { signal });
        if (!response.ok) {
          const message = `Frame request failed with ${response.status}.`;
          throw Object.assign(new Error(message), { status: response.status });
        }
        return response.blob();
      },
      onChange: frameSettled,
    });
    loader.start(index);
    report();
  }

  function frameSettled() {
    if (shown === null) showFirst();
    if (waiting) tick();
    report();
  }

  /** Show the wanted frame. If it failed, show the next good one. */
  function showFirst() {
    const { states } = loader;
    if (states[index] === 'loaded') draw(index);
    if (states[index] !== 'failed') return;
    const next = nextPlayable(states, index);
    if (next !== null) draw(next);
  }

  // --- Draw -----------------------------------------------------------------

  function decode(i) {
    if (!decoded.has(i)) {
      const blob = loader.blobs[i];
      decoded.set(i, request.grayscale ? decodeIndexes(blob) : createImageBitmap(blob));
    }
    return decoded.get(i);
  }

  function forgetDecoded(keep) {
    for (const [i, frame] of decoded) {
      if (keep(i)) continue;
      decoded.delete(i);
      frame.then((image) => image.close?.(), () => {});
    }
  }

  async function draw(i, isPlayback = false) {
    index = i;
    const from = loader;
    let frame;
    try {
      frame = await decode(i);
    } catch {
      if (from === loader) {
        loader.states[i] = 'failed';
        if (i === index) {
          // Do not show the old image with the new time. During playback, stay
          // on the old frame. If not, frameSettled() shows the next good one.
          if (isPlayback && shown !== null) index = shown;
          else {
            shown = null;
            detach();
          }
        }
        frameSettled();
      }
      return;
    }
    // The user can select another frame or view during the decode.
    if (from !== loader || i !== index) return;
    if (isPlayback && !playing) {
      index = shown ?? i; // Paused during the decode. Keep the frame.
      report();
      return;
    }

    const isNewView = shown === null || !canvas;
    if (isNewView) {
      canvas = document.createElement('canvas');
      canvas.width = view.width;
      canvas.height = view.height;
    }
    paint(frame);
    shown = i;
    if (isNewView) attach();
    else refreshSource();
    report();

    // Decode the next few frames now, so that playback is smooth.
    const { length } = loader.states;
    const ahead = (n) => (n - i + length) % length;
    forgetDecoded((n) => ahead(n) <= FRAMES_AHEAD);
    for (let step = 1; step <= FRAMES_AHEAD; step++) {
      const n = (i + step) % length;
      if (loader.states[n] === 'loaded') decode(n).catch(() => {});
    }
  }

  function paint(frame) {
    const context = canvas.getContext('2d');
    if (request.grayscale) {
      const image = new ImageData(frame.width, frame.height);
      recolor(frame.indexes, getTable(), image.data);
      context.putImageData(image, 0, 0);
    } else {
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(frame, 0, 0);
    }
  }

  function refreshSource() {
    const source = map.getSource(ID);
    if (!source) return;
    // MapLibre reads the canvas again only while the source "plays".
    source.play();
    source.pause();
    map.triggerRepaint();
  }

  /**
   * Put the present frame on the map. Also used after a basemap change.
   * MapLibre refuses a new layer while a style loads.
   */
  function attach() {
    if (!isStyleReady()) return;
    detach();
    if (!canvas || !view || shown === null) return;
    map.addSource(ID, {
      type: 'canvas', canvas, coordinates: view.coordinates, animate: false,
    });
    map.addLayer(
      { id: ID, type: 'raster', source: ID, paint: { 'raster-fade-duration': 0 } },
      weatherBeforeId(map));
    refreshSource();
  }

  function detach() {
    if (map.getLayer(ID)) map.removeLayer(ID);
    if (map.getSource(ID)) map.removeSource(ID);
  }

  // --- Play -----------------------------------------------------------------

  async function tick() {
    clearTimeout(timer);
    if (!playing || moving || !loader) return;
    const { states } = loader;
    started ||= canStart(states, index);
    const next = started ? nextPlayable(states, index) : null;
    waiting = next === null;
    if (waiting && !states.includes('empty')) {
      pause(); // Every frame failed.
      return;
    }
    if (waiting) {
      report();
      return; // frameSettled() calls tick() again.
    }
    const delay = lastDraw + 1000 / fps - performance.now();
    timer = setTimeout(async () => {
      lastDraw = performance.now();
      if (next !== shown) await draw(next, true);
      tick();
    }, Math.max(0, delay));
  }

  function play() {
    if (!request || playing) return;
    playing = true;
    report();
    tick();
  }

  function pause() {
    if (!playing) return;
    playing = false;
    waiting = false;
    clearTimeout(timer);
    index = shown ?? index; // A frame can be in the decoder. Keep this one.
    report();
  }

  /** Show a frame. Skip failed frames in the direction of the move. */
  function seek(wanted) {
    if (!request) return;
    pause();
    const { length } = request.times;
    const direction = wanted < index ? -1 : 1;
    let i = wanted;
    for (let n = 0; n < length && loader?.states[i] === 'failed'; n++) {
      i = (i + direction + length) % length;
    }
    index = i;
    if (loader?.states[i] === 'loaded') draw(i);
    else {
      // Do not show the old image with the new time. frameSettled() shows the
      // frame when it arrives.
      shown = null;
      detach();
    }
    report();
  }

  /** Go to the previous (-1) or next (1) frame. */
  function step(delta) {
    if (!request) return;
    const { length } = request.times;
    let i = (index + delta + length) % length;
    for (let n = 0; n < length && loader?.states[i] === 'failed'; n++) i = (i + delta + length) % length;
    seek(i);
  }

  // --- Map moves ------------------------------------------------------------

  // The frames belong to one view. After a move, load them again.
  function onMoveStart() {
    if (!request) return;
    clearTimeout(moveTimer);
    clearTimeout(timer);
    moving = true; // This also holds playback. `playing` keeps the user's choice.
    loader?.cancel();
    report();
  }

  function onMoveEnd() {
    if (!request) return;
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      moving = false;
      loadView();
      tick();
    }, WAIT_AFTER_MOVE);
  }

  map.on('movestart', onMoveStart);
  map.on('moveend', onMoveEnd);

  return {
    load(newRequest) {
      this.destroy();
      request = newRequest;
      index = newRequest.startIndex ?? 0;
      loadView();
    },
    play,
    pause,
    step,
    seek,
    attach,
    setSpeed(value) { fps = value; },
    /** Show the present palette on the frame that is on the map. */
    async repaint() {
      if (!request?.grayscale || shown === null) return;
      const from = loader;
      const i = shown;
      const frame = await decode(i);
      if (from !== loader || i !== shown) return;
      paint(frame);
      refreshSource();
    },
    isPlaying: () => playing,
    currentIndex: () => index,
    currentTime: () => (request ? request.times[shown ?? index] : null),
    destroy() {
      clearTimeout(timer);
      clearTimeout(moveTimer);
      loader?.cancel();
      forgetDecoded(() => false);
      detach();
      request = view = loader = canvas = shown = null;
      index = 0;
      playing = waiting = started = moving = false;
    },
  };
}
