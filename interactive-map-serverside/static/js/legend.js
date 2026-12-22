// The legend: a small window on the map that the user can move.

import { drawStrip, make, spread } from './dom.js';
import { dataRange, valueAt } from './palettes.js';
import { loadSetting, saveSetting } from './settings.js';

const KEY_STEP = 16;
const MARGIN = 20;

export function createLegend(element, { onClose }) {
  const area = element.parentElement;
  const title = make('h2');
  const close = make('button', { className: 'icon', title: 'Hide legend', onclick: onClose });
  close.setAttribute('aria-label', 'Hide legend');
  close.innerHTML = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M1 1L11 11M11 1L1 11"/></svg>';
  const handle = make('div', { className: 'handle', tabIndex: 0 }, title);
  handle.setAttribute('role', 'group');
  handle.setAttribute('aria-label', 'Legend position. Use the arrow keys to move it.');
  const strip = make('canvas', { className: 'strip' });
  const labels = make('div', { className: 'labels' });
  element.append(make('header', {}, handle, close), strip, labels);

  let place = loadSetting('legend-position', null); // { left, top } in pixels

  /** Put the legend at its place, but always inside the map. */
  function arrange() {
    if (element.hidden) return;
    const right = area.clientWidth - element.offsetWidth;
    const bottom = area.clientHeight - element.offsetHeight;
    // The first place is at the bottom right, above the map credits.
    const { left, top } = place ?? { left: right - MARGIN, top: bottom - 2.5 * MARGIN };
    element.style.left = `${Math.max(0, Math.min(right, left))}px`;
    element.style.top = `${Math.max(0, Math.min(bottom, top))}px`;
  }

  function moveTo(left, top) {
    place = { left, top };
    arrange();
    // Keep the limited place, so that the next move starts there.
    place = { left: element.offsetLeft, top: element.offsetTop };
    saveSetting('legend-position', place);
  }

  handle.onpointerdown = (event) => {
    if (event.button !== 0) return;
    handle.setPointerCapture(event.pointerId);
    const dx = event.clientX - element.offsetLeft;
    const dy = event.clientY - element.offsetTop;
    handle.onpointermove = (move) => moveTo(move.clientX - dx, move.clientY - dy);
    handle.onpointerup = handle.onpointercancel = () => { handle.onpointermove = null; };
  };
  handle.onkeydown = (event) => {
    const step = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    }[event.key];
    if (!step) return;
    event.preventDefault();
    moveTo(element.offsetLeft + step[0] * KEY_STEP, element.offsetTop + step[1] * KEY_STEP);
  };
  new ResizeObserver(arrange).observe(area);

  return {
    /** Show the colors that are on the map now. */
    show(name, table, entries) {
      const range = dataRange(entries);
      title.textContent = name;
      drawStrip(strip, table, range);

      const ticks = spread(range, 5).filter((index) => valueAt(entries, index));
      labels.replaceChildren(...ticks.map((index, i) => {
        const { number, unit } = valueAt(entries, index);
        const isLast = i === ticks.length - 1;
        const label = make('span', { textContent: isLast ? `${number} ${unit}` : number });
        // The middle of the color for this index.
        const part = (index - range.first + 0.5) / (range.last - range.first + 1);
        label.style.left = `${part * 100}%`;
        label.className = i === 0 ? 'first' : isLast ? 'last' : '';
        return label;
      }));
      if (!ticks.length) labels.textContent = 'No values published';
      arrange();
    },
    setVisible(visible) {
      element.hidden = !visible;
      arrange();
    },
  };
}
