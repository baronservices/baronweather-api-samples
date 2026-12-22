// The bar at the bottom: Play, the time on the map, and one mark per frame.

import { formatLocal, formatUtc } from './time.js';

const SPEEDS = [5, 10, 20, 30];
const PLAY = 'M0 0L14 8L0 16Z';
const PAUSE = 'M0 0H5V16H0ZM9 0H14V16H9Z';

export function createTimeBar(bar, { onPlay, onStep, onSeek, onSpeed }) {
  const find = (selector) => bar.querySelector(selector);
  const play = find('#play');
  const slider = find('#frames input');
  const canvas = find('#frames canvas');
  const speed = find('#speed');
  let last = null;

  for (const fps of SPEEDS) speed.add(new Option(`${fps} frames/s`, fps, fps === 10, fps === 10));
  play.onclick = onPlay;
  find('#previous').onclick = () => onStep(-1);
  find('#next').onclick = () => onStep(1);
  slider.oninput = () => onSeek(Number(slider.value));
  speed.onchange = () => onSpeed(Number(speed.value));
  new ResizeObserver(() => last && drawMarks(last)).observe(canvas);

  /** Shapes, not only colors: tall is now, solid is loaded, dashed is failed. */
  function drawMarks({ states, index }) {
    const scale = devicePixelRatio;
    const { clientWidth: width, clientHeight: height } = canvas;
    canvas.width = width * scale;
    canvas.height = height * scale;
    const context = canvas.getContext('2d');
    context.scale(scale, scale);
    const slot = width / states.length;
    const gap = slot > 6 ? 3 : slot > 3 ? 1 : 0;

    const mark = (i, tall, least = 0) => {
      const wide = Math.max(slot - gap, least);
      const left = Math.min(width - wide, Math.max(0, i * slot + (slot - gap - wide) / 2));
      return [left, height - tall, wide, tall];
    };
    context.fillStyle = '#4a4a4a';
    states.forEach((state, i) => {
      if (state === 'loaded') context.fillRect(...mark(i, 15));
      if (state === 'empty') context.fillRect(...mark(i, 5));
    });
    // Draw these last, and never too thin, so that they are easy to see.
    states.forEach((state, i) => {
      if (state !== 'failed') return;
      const [x, y, w, h] = mark(i, 18, 3);
      context.clearRect(x, 0, w, height);
      context.fillStyle = '#a3142a';
      for (let part = 0; part < 3; part++) context.fillRect(x, y + part * 7, w, h / 3 - 2);
    });
    context.fillStyle = '#000000';
    context.fillRect(...mark(index, height, 4));
  }

  function showTime(iso) {
    find('#time-local').textContent = iso ? formatLocal(iso) : '';
    find('#time-utc').textContent = iso ? formatUtc(iso) : '';
  }

  function setPlay(label, path) {
    if (play.textContent.trim() === label) return;
    play.querySelector('span').textContent = label;
    play.querySelector('path').setAttribute('d', path);
  }

  return {
    /** Show the correct bar before the data arrives. */
    clear(view, waiting = false) {
      last = null;
      bar.classList.toggle('static', view === 'static');
      find('#protocol').textContent = view === 'static' ? 'TMS: static view' : 'WMS: animation';
      setPlay(waiting ? 'Loading' : 'Play', waiting ? PAUSE : PLAY);
      showTime(null);
      find('#frame-count').textContent = '';
      find('#frames-failed').textContent = '';
      canvas.width = 0;
    },
    showStatic: showTime,
    showAnimation(state) {
      const { index, times, states, playing, waiting, failed, onMap } = state;
      last = state;
      setPlay(waiting ? 'Loading' : playing ? 'Pause' : 'Play', playing ? PAUSE : PLAY);
      showTime(times[index]);
      find('#frame-count').textContent = `Frame ${index + 1} of ${times.length}${onMap ? '' : ', loading'}`;
      find('#frames-failed').textContent =
        failed ? `${failed} ${failed === 1 ? 'frame' : 'frames'} failed` : '';
      slider.max = times.length - 1;
      slider.value = index;
      slider.setAttribute('aria-valuetext', `${index + 1} of ${times.length}, ${formatLocal(times[index])}`);
      drawMarks({ states, index });
    },
  };
}
