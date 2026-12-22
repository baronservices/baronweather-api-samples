// The palette editor. The user sets a few colors on a gradient bar, and the
// app calculates the color of each index between them.

import { addRadios, closeButton, drawStrip, make, selectRadio, spread } from './dom.js';
import {
  addStop, checkImport, dataRange, deletePalette, editableCopy, exactCopy, isSaved,
  moveStop, removeStop, savePalette, tableFor, toHex, valueAt, withoutId,
} from './palettes.js';

const MAX_FILE_BYTES = 64 * 1024;
const LABEL_WIDTH = 38;

export function createEditor(element, { onChange, onSaved, onDeleted, onClose }) {
  element.innerHTML = `
    <header><h2>Palette editor</h2><span data-id="close-place"></span></header>
    <label class="inline">Name <input type="text" data-id="name" maxlength="60"></label>
    <p>Drag a handle to move a color. Click the bar to add one.</p>
    <div data-id="gradient" class="gradient"><div data-id="bar" class="bar"></div><div data-id="handles"></div></div>
    <div id="palette-mode" class="segments" role="radiogroup" aria-label="Blend"></div>
    <p data-id="approximate" class="inline" hidden>This copy is approximate.
      <button data-id="exact">Use exact steps</button></p>
    <section>
      <h3 data-id="selected"></h3>
      <div class="pair">
        <input type="color" data-id="color" aria-label="Color">
        <input type="text" data-id="hex" aria-label="Color code" maxlength="7" spellcheck="false">
        <button data-id="remove">Delete color</button>
      </div>
      <label class="stack"><span data-id="opacity-text"></span>
        <input type="range" data-id="opacity" min="0" max="255"></label>
    </section>
    <section><h3>Colors by pixel index</h3><div data-id="cells" class="cells"></div></section>
    <section>
      <p data-id="message" role="status"></p>
      <div class="pair wrap">
        <button class="main" data-id="save">Save</button><button data-id="save-as">Save as new</button>
        <button data-id="import">Import</button><button data-id="export">Export</button>
        <button data-id="delete">Delete palette</button>
      </div>
      <input type="file" data-id="file" accept=".json,application/json" hidden>
    </section>`;
  const ui = {};
  for (const part of element.querySelectorAll('[data-id]')) ui[part.dataset.id] = part;

  ui['close-place'].replaceWith(closeButton('Close the editor', onClose));

  let palette = null;
  let entries = null;
  let range = null;
  let selected = 0;
  let approximate = false;
  let edited = false;

  addRadios(element.querySelector('#palette-mode'), [['linear', 'Smooth'], ['step', 'Steps']], 'linear',
    (mode) => change({ mode }));

  // --- Show -----------------------------------------------------------------

  const position = (index) => `${(100 * (index - range.first)) / Math.max(1, range.last - range.first)}%`;

  /** "35 dBZ", or "index 35" if the product publishes no values. */
  function describe(index) {
    const value = valueAt(entries, index);
    return value ? `${value.number} ${value.unit}` : `index ${index}`;
  }

  function render() {
    const { stops, mode } = palette;
    const stop = stops[selected];
    const table = tableFor(palette, entries);

    if (ui.name !== document.activeElement) ui.name.value = palette.name;
    selectRadio(element.querySelector('#palette-mode'), mode);
    ui.bar.style.setProperty('--gradient', gradient(stops, mode));
    renderHandles(stops);

    ui.selected.textContent = `Selected color: ${describe(stop.index)}`;
    ui.color.value = stop.color.slice(0, 7);
    if (ui.hex !== document.activeElement) ui.hex.value = stop.color.slice(0, 7);
    const opacity = parseInt(stop.color.slice(7), 16);
    ui.opacity.value = opacity;
    ui['opacity-text'].textContent = `Opacity: ${Math.round(opacity / 2.55)}%`;
    ui.remove.disabled = stops.length === 1;

    ui.approximate.hidden = !approximate;
    ui.exact.hidden = !exactCopy(entries, palette.product);
    ui.delete.hidden = ui['save-as'].hidden = !isSaved(palette);
    renderCells(table);
  }

  function gradient(stops, mode) {
    const parts = [`transparent ${position(stops[0].index)}`];
    stops.forEach(({ index, color }, i) => {
      parts.push(`${color} ${position(index)}`);
      if (mode === 'step' && stops[i + 1]) parts.push(`${color} ${position(stops[i + 1].index)}`);
    });
    return `linear-gradient(90deg, ${parts.join(', ')})`;
  }

  function renderHandles(stops) {
    // Keep the elements during a drag. A new element would end the drag.
    while (ui.handles.children.length > stops.length) ui.handles.lastChild.remove();
    while (ui.handles.children.length < stops.length) addHandle(ui.handles.children.length);

    const width = ui.gradient.clientWidth || 300;
    // Labels that would cover each other: keep the selected one first, then
    // the ends, then the others.
    const labels = new Map();
    const last = stops.length - 1;
    for (const i of [selected, 0, last, ...stops.keys()]) {
      const x = (parseFloat(position(stops[i].index)) / 100) * width;
      if ([...labels.values()].every((other) => Math.abs(other - x) >= LABEL_WIDTH)) labels.set(i, x);
    }
    stops.forEach(({ index, color }, i) => {
      const handle = ui.handles.children[i];
      handle.style.left = position(index);
      handle.style.setProperty('--color', color.slice(0, 7));
      handle.classList.toggle('selected', i === selected);
      handle.setAttribute('aria-valuemin', i ? stops[i - 1].index + 1 : range.first);
      handle.setAttribute('aria-valuemax', i < stops.length - 1 ? stops[i + 1].index - 1 : range.last);
      handle.setAttribute('aria-valuenow', index);
      handle.setAttribute('aria-valuetext', `${describe(index)}, ${color.slice(0, 7)}`);
      const value = valueAt(entries, index);
      const text = value ? `${value.number}${i === last ? ` ${value.unit}` : ''}` : index;
      handle.firstChild.textContent = labels.has(i) ? text : '';
    });
  }

  function addHandle(i) {
    const handle = make('div', { className: 'color-handle', tabIndex: 0 }, make('span'));
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', `Color ${i + 1}`);
    handle.onfocus = () => select(i);
    handle.onpointerdown = (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      handle.focus();
      handle.setPointerCapture(event.pointerId);
      // Keep the distance between the pointer and the handle.
      const box = handle.getBoundingClientRect();
      const offset = event.clientX - (box.left + box.width / 2);
      handle.onpointermove = (move) => moveHandle(i, indexAt(move.clientX - offset));
      handle.onpointerup = handle.onpointercancel = () => { handle.onpointermove = null; };
    };
    handle.onkeydown = (event) => {
      const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
      if (step) moveHandle(i, palette.stops[i].index + step);
      else if (event.key === 'Delete' || event.key === 'Backspace') removeSelected();
      else return;
      event.preventDefault();
    };
    ui.handles.append(handle);
  }

  /** Show the result of the calculation: one color for each index. */
  function renderCells(table) {
    const count = range.last - range.first + 1;
    const strip = make('canvas', { className: 'strip' });
    drawStrip(strip, table, range);
    // Few colors: a number for each. Many colors: a few numbers.
    const numbers = spread(range, count <= 32 ? count : 5).map((index) => {
      const label = make('span', { textContent: index });
      label.style.left = `${(100 * (index - range.first + 0.5)) / count}%`;
      return label;
    });
    ui.cells.replaceChildren(strip, make('div', { className: 'labels' }, ...numbers));
  }

  // --- Change ---------------------------------------------------------------

  function change(changes) {
    palette = { ...palette, ...changes };
    edited = true;
    ui.message.textContent = '';
    render();
    onChange(palette);
  }

  function select(i) {
    if (selected === i) return;
    selected = i;
    render();
  }

  function indexAt(clientX) {
    const box = ui.bar.getBoundingClientRect();
    return Math.round(range.first + ((clientX - box.left) / box.width) * (range.last - range.first));
  }

  function moveHandle(i, index) {
    const stops = moveStop(palette.stops, i, index, range);
    if (stops[i].index !== palette.stops[i].index) change({ stops });
  }

  function removeSelected() {
    const stops = removeStop(palette.stops, selected);
    if (stops === palette.stops) return;
    selected = Math.max(0, selected - 1);
    change({ stops });
    ui.handles.children[selected].focus();
  }

  function setColor(rgb, opacity = palette.stops[selected].color.slice(7)) {
    change({
      stops: palette.stops.map((stop, i) => (i === selected ? { ...stop, color: rgb + opacity } : stop)),
    });
  }

  ui.bar.onclick = (event) => {
    const index = Math.max(range.first, Math.min(range.last, indexAt(event.clientX)));
    // The new color is the present color at that place, so the map stays equal.
    // Before the first color the bar is empty, so use the first color there.
    const color = index < palette.stops[0].index
      ? palette.stops[0].color
      : toHex(tableFor(palette, entries).slice(index * 4, index * 4 + 4));
    const stops = addStop(palette.stops, index, color);
    selected = stops.findIndex((stop) => stop.index === index);
    if (stops === palette.stops) render();
    else change({ stops });
    ui.handles.children[selected].focus();
  };
  ui.color.oninput = () => setColor(ui.color.value);
  ui.hex.oninput = () => {
    if (/^#[0-9a-f]{6}$/i.test(ui.hex.value)) setColor(ui.hex.value.toLowerCase());
  };
  ui.hex.onblur = render;
  ui.opacity.oninput = () =>
    setColor(palette.stops[selected].color.slice(0, 7), Number(ui.opacity.value).toString(16).padStart(2, '0'));
  ui.remove.onclick = removeSelected;
  ui.name.oninput = () => change({ name: ui.name.value });
  ui.exact.onclick = () => {
    const { stops, mode } = exactCopy(entries, palette.product);
    selected = 0;
    approximate = false;
    change({ stops, mode });
  };

  // --- Save, import, export -------------------------------------------------

  /** Run an action, and show its result or its error in the editor. */
  async function run(action) {
    try {
      ui.message.textContent = (await action()) ?? '';
      ui.message.classList.remove('error');
    } catch (error) {
      ui.message.textContent = error.message;
      ui.message.classList.add('error');
    }
  }

  async function save(wanted) {
    const problem = checkImport(wanted, wanted.product, entries);
    if (problem) throw new Error(problem);
    const before = entries;
    element.inert = true; // No edits until the server answers.
    const saved = await savePalette(wanted).finally(() => { element.inert = false; });
    onSaved(saved);
    // The user can close the editor or change the product during the save.
    if (element.hidden || entries !== before) return '';
    palette = saved;
    edited = false;
    approximate = false;
    render();
    return `Saved "${saved.name}" on the server.`;
  }

  ui.save.onclick = () => run(() => save(palette));
  ui['save-as'].onclick = () => run(() => {
    const name = `Copy of ${palette.name}`.slice(0, 60);
    return save({ ...withoutId(palette), name });
  });
  ui.delete.onclick = () => run(async () => {
    if (!confirm(`Delete the palette "${palette.name}" from the server?`)) return '';
    const { id } = palette;
    await deletePalette(id);
    edited = false;
    onDeleted(id);
    return '';
  });
  ui.export.onclick = () => {
    const file = new Blob([JSON.stringify(withoutId(palette), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(file);
    const name = palette.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'palette';
    make('a', { href: url, download: `${name}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  ui.import.onclick = () => ui.file.click();
  ui.file.onchange = () => run(async () => {
    const [file] = ui.file.files;
    ui.file.value = ''; // So that the user can select the same file again.
    if (!file) return '';
    if (file.size > MAX_FILE_BYTES) throw new Error('This file is too large for a palette.');
    let data;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error('This file is not valid JSON.');
    }
    const problem = checkImport(data, palette.product, entries);
    if (problem) throw new Error(problem);
    if (edited && !confirm('Discard the changes that are not saved?')) return '';
    palette = withoutId(data);
    selected = 0;
    approximate = false;
    change({});
    return 'Imported. Select Save to keep it on the server.';
  });

  return {
    /** Edit a palette. A built-in palette stays as it is: edit a copy. */
    open(original, newEntries) {
      entries = newEntries;
      range = dataRange(entries);
      selected = 0;
      edited = false;
      if (original.id && !isSaved(original)) {
        ({ palette, approximate } = editableCopy(original, entries));
      } else {
        palette = original;
        approximate = false;
      }
      element.hidden = false;
      ui.message.textContent = '';
      ui.message.classList.remove('error');
      render();
      onChange(palette);
    },
    close() {
      element.hidden = true;
      edited = false;
    },
    isOpen: () => !element.hidden,
    hasUnsavedEdits: () => edited,
  };
}
