// Connect the parts. Each API task has its own file:
//
//   instances.js      which times have data
//   tms.js            static view: tiles
//   wms-animation.js  animation: one image for each time
//   recolor.js        grayscale indexes to colors
//   palettes.js       palette rules, and palettes saved on the server
//   point-query.js    the value at one place
//   basemap.js        the map below the weather
//
// The browser asks only this app's server. The server signs each request, so
// no key or signature is in the browser.

import { fetchJson } from './api.js';
import { createMap, setBasemap } from './basemap.js';
import { createCalendar } from './calendar.js';
import { addRadios, make, selectRadio } from './dom.js';
import { getInstance, getPeriod } from './instances.js';
import { createLegend } from './legend.js';
import { createEditor } from './palette-editor.js';
import { builtIns, listPalettes, publishedTable, tableFor } from './palettes.js';
import { createPointQuery } from './point-query.js';
import { loadSetting, saveSetting } from './settings.js';
import { formatLocal, loopStart } from './time.js';
import { createTimeBar } from './time-bar.js';
import { registerIndexTiles, removeTms, repaintTms, showTms } from './tms.js';
import { createAnimation } from './wms-animation.js';

const $ = (id) => document.getElementById(id);

const state = {
  product: null, // One entry of `products` in /api/config.
  grayscale: false,
  view: 'static', // Or 'animation'.
  start: null, // The selected start time in UTC. null means Latest.
  at: null, // After an animation, Static shows this time.
  hours: 1,
  time: null, // Static: the instance on the map.
  times: [], // Animation: every instance in the period.
  entries: null, // The published color table of the product.
  palette: null, // The palette for Grayscale.
  savedPalettes: [],
};

let map;
let animation;
let timeBar;
let calendar;
let legend;
let editor;
let pointQuery;
let table = null; // The colors on the map now. See palettes.js.
let styleReady = false;
let drawSkipped = false; // The style was not ready, so draw when it is.
let loading = false; // A refresh is not complete.
let playWanted = false; // Play was pressed before the frames were known.
let basemapError = '';
let failureShown = false;

// Each refresh gets a number. If the user changes something during a request,
// the number is old, and the late reply is not used.
let generation = 0;

function setStatus(text, isError = false) {
  // A basemap error stays until a basemap loads.
  $('status').textContent = text || basemapError;
  $('status').classList.toggle('error', isError || (!text && basemapError !== ''));
}

// --- Get and draw the weather -----------------------------------------------

const legends = new Map();

/** The published color table. */
async function getEntries({ product, config }) {
  if (!legends.has(product)) {
    const legend = await fetchJson(`/api/legend/${product}/${config}`);
    legends.set(product, legend.palettes[0].entries);
  }
  return legends.get(product);
}

/** Find the time or times to show, then draw them. */
async function refresh({ play = false } = {}) {
  const mine = ++generation;
  const { product, view, start, at, hours } = state;
  animation.destroy();
  removeTms(map);
  pointQuery.close();
  state.time = null;
  state.times = [];
  // This can change the height of the map. Do it before the frames load.
  playWanted = play;
  loading = true;
  timeBar.clear(view, playWanted);
  setStatus('Loading');

  try {
    const entries = await getEntries(product).catch((error) => {
      // Standard images have their colors, so they need no color table.
      if (state.grayscale) throw error;
      return null;
    });
    if (mine !== generation) return;
    if (entries && state.entries !== entries) {
      state.entries = entries;
      state.palette = builtIns(product.product, entries)[0];
      showPalettes();
    }
    updateTable();

    if (view === 'static') {
      const time = await getInstance(product, at ?? start);
      if (mine !== generation) return;
      state.time = time;
    } else {
      const from = start ?? loopStart(await getInstance(product), hours);
      const times = await getPeriod(product, from, hours);
      if (mine !== generation) return;
      if (!times.length) throw new Error('No data for this time.');
      state.times = times;
    }
    loading = false;
    setStatus('');
    draw();
  } catch (error) {
    if (mine !== generation) return;
    loading = false;
    playWanted = false;
    timeBar.clear(view);
    setStatus(error.message, true);
  }
}

/** Draw the present time or times. The map style must be ready. */
function draw(startIndex = 0) {
  failureShown = false;
  drawSkipped = !styleReady;
  if (drawSkipped) {
    // Without a basemap, Play cannot start. Do not show "Loading".
    if (basemapError) {
      playWanted = false;
      timeBar.clear(state.view);
    }
    return;
  }
  const { product: { product, config }, grayscale, time, times } = state;
  if (state.view === 'static' && time) {
    showTms(map, { product, config, time, grayscale });
    timeBar.showStatic(time);
  } else if (times.length) {
    animation.load({ product, config, times, grayscale, startIndex });
    if (playWanted) animation.play();
    playWanted = false;
  }
}

/** Draw again, for example in the other version. Keep the frame and playback. */
function redraw() {
  playWanted ||= animation.isPlaying();
  draw(animation.currentIndex());
}

function pressPlay() {
  if (state.view === 'static') selectView('animation', { play: true });
  else if (loading || (drawSkipped && !basemapError)) {
    playWanted = !playWanted;
    timeBar.clear('animation', playWanted);
  } else if (animation.isPlaying()) animation.pause();
  else animation.play();
}

/** Calculate the colors again, and show them. */
function updateTable() {
  const { grayscale, palette, entries } = state;
  if (!entries) table = null;
  else table = grayscale ? tableFor(palette, entries) : publishedTable(entries);
  legend.show(state.product.label, table, entries);
  pointQuery.repaint();
}

let repaintPlanned = false;

/** Show a palette change. Many changes in one screen frame are one repaint. */
function repaint() {
  if (repaintPlanned) return;
  repaintPlanned = true;
  requestAnimationFrame(() => {
    repaintPlanned = false;
    if (!state.entries) return; // A new product is loading.
    updateTable();
    if (state.view === 'static') repaintTms(map);
    else animation.repaint();
  });
}

let lastIndex = null;

function onAnimation(frames) {
  timeBar.showAnimation(frames);
  if (frames.index !== lastIndex) pointQuery.close();
  lastIndex = frames.index;
  if (frames.failed === frames.states.length) {
    setStatus('No frame could be loaded.', true);
  } else if (frames.crossesAntimeridian) {
    setStatus('This view crosses 180 degrees. One WMS image cannot show both sides. The Static view shows them.');
  } else {
    setStatus('');
  }
}

// --- Controls ---------------------------------------------------------------

/** False if the user wants to keep the edits that are not saved. */
function canLeaveEditor() {
  return !editor.hasUnsavedEdits() || confirm('Discard the palette changes that are not saved?');
}

function closeEditor() {
  editor.close();
  $('edit-palette').setAttribute('aria-expanded', 'false');
}

function selectProduct(entry) {
  if (!canLeaveEditor()) {
    selectRadio($('products'), state.product.product);
    return;
  }
  closeEditor();
  state.product = entry;
  // The old colors are not for this product. refresh() gets the new ones.
  state.entries = null;
  $('palette').disabled = $('edit-palette').disabled = true;
  refresh();
}

function selectVersion(grayscale) {
  state.grayscale = grayscale;
  $('palette-field').hidden = !grayscale;
  // Standard hides the editor, but keeps the edits.
  $('editor').classList.toggle('standard', !grayscale);
  if (!state.entries) {
    // Grayscale needs the color table, so ask for it again.
    refresh({ play: playWanted || animation.isPlaying() });
    return;
  }
  updateTable();
  if (!loading) redraw();
}

function selectView(view, options) {
  if (view === 'static') state.at = animation.currentTime();
  state.view = view;
  showStart();
  selectRadio($('view'), view);
  $('lapse-field').hidden = view === 'static';
  refresh(options);
}

/** `start` is a UTC time, or null for Latest. */
function selectStart(start) {
  state.start = start;
  state.at = null;
  showStart();
  refresh();
}

function showStart() {
  // After an animation, Static shows the time of the last frame.
  const time = (state.view === 'static' ? state.at : null) ?? state.start;
  $('start-time').textContent = time ? formatLocal(time) : 'Latest';
  calendar.set(time ?? new Date().toISOString());
}

function showPalettes() {
  const { product: { product }, entries, palette, savedPalettes } = state;
  const group = (label, list) => make('optgroup', { label },
    ...list.map((p) => new Option(p.name, p.id, false, p.id === palette.id)));
  const saved = savedPalettes.filter((p) => p.product === product);
  $('palette').disabled = $('edit-palette').disabled = false;
  $('palette').replaceChildren(group('Built-in', builtIns(product, entries)));
  if (saved.length) $('palette').append(group('Saved', saved));
  if (!palette.id) $('palette').prepend(new Option(`${palette.name}, unsaved`, '', true, true));
}

function selectPalette(id) {
  if (!canLeaveEditor()) {
    showPalettes();
    return;
  }
  closeEditor();
  const { product: { product }, entries, savedPalettes } = state;
  state.palette = [...builtIns(product, entries), ...savedPalettes].find((p) => p.id === id);
  showPalettes();
  repaint();
}

let beforeEdit = null; // The palette to show again if the user discards.

function toggleEditor() {
  if (editor.isOpen()) {
    if (!canLeaveEditor()) return;
    const discard = editor.hasUnsavedEdits() || !state.palette.id;
    closeEditor();
    if (discard) state.palette = beforeEdit;
    showPalettes();
    repaint();
    $('edit-palette').focus();
  } else if (state.entries) {
    beforeEdit = state.palette;
    editor.open(state.palette, state.entries);
    $('edit-palette').setAttribute('aria-expanded', 'true');
  }
}

function setTool(button, key, on, apply) {
  const set = (value) => {
    button.setAttribute('aria-pressed', value);
    saveSetting(key, value);
    apply(value);
  };
  button.onclick = () => set(button.getAttribute('aria-pressed') !== 'true');
  set(loadSetting(key, on) === true);
}

// --- Start ------------------------------------------------------------------

async function start() {
  // Only narrow screens show this button.
  $('show-controls').onclick = () => {
    const open = $('controls').classList.toggle('open');
    $('show-controls').setAttribute('aria-expanded', open);
  };

  const config = await fetchJson('/api/config');
  [state.product] = config.products;

  addRadios($('products'), config.products.map((p) => [p.product, p.label]), state.product.product,
    (code) => selectProduct(config.products.find((p) => p.product === code)));
  addRadios($('version'), [['standard', 'Standard'], ['grayscale', 'Grayscale']], 'standard',
    (value) => selectVersion(value === 'grayscale'));
  addRadios($('view'), [['static', 'Static'], ['animation', 'Animation']], 'static', selectView);
  for (let h = 1; h <= 12; h++) $('lapse').add(new Option(h === 1 ? '1 hour' : `${h} hours`, h));

  timeBar = createTimeBar($('timebar'), {
    onPlay: pressPlay,
    onStep: (delta) => animation.step(delta),
    onSeek: (index) => animation.seek(index),
    onSpeed: (fps) => animation.setSpeed(fps),
  });
  calendar = createCalendar($('start-time'), $('calendar'), { onSelect: selectStart });

  if (!config.credentials) {
    // The weather and the basemap both need the credentials.
    setStatus(config.setupMessage, true);
    for (const control of document.querySelectorAll('button:not(.narrow), select, input')) {
      control.disabled = true;
    }
    return;
  }

  map = createMap('map', $('basemap').value, config);
  animation = createAnimation(map, {
    getTable: () => table, isStyleReady: () => styleReady, onChange: onAnimation,
  });
  registerIndexTiles(() => table);
  pointQuery = createPointQuery(map, {
    getState: () => ({
      product: state.product,
      time: state.view === 'static' ? state.time : animation.currentTime(),
      table,
      published: state.entries && publishedTable(state.entries),
    }),
    onQuery: () => animation.pause(),
  });
  legend = createLegend($('legend'), { onClose: () => $('tool-legend').click() });
  editor = createEditor($('editor'), {
    onChange: (palette) => {
      state.palette = palette;
      showPalettes();
      repaint();
    },
    onSaved: (palette, isActive) => {
      state.savedPalettes = [...state.savedPalettes.filter((p) => p.id !== palette.id), palette];
      // The product can change while the server saves.
      if (palette.product !== state.product.product || !state.entries) return;
      if (isActive) state.palette = beforeEdit = palette;
      else if (!editor.isOpen() && state.palette.id === palette.id) state.palette = palette;
      showPalettes();
      repaint();
    },
    onDeleted: (id) => {
      state.savedPalettes = state.savedPalettes.filter((p) => p.id !== id);
      if (!state.entries) return; // A new product is loading.
      // The user can select another palette while the server deletes.
      if (state.palette.id === id) selectPalette('published');
      else showPalettes();
    },
    onClose: toggleEditor,
  });
  setTool($('tool-point'), 'point-query', false, pointQuery.setEnabled);
  setTool($('tool-legend'), 'legend', true, legend.setVisible);

  $('basemap').onchange = (event) => {
    styleReady = false;
    setBasemap(map, event.target.value);
  };
  // A new style has no weather layer, so add it again.
  map.on('style.load', () => {
    styleReady = true;
    const isErrorShown = basemapError && $('status').textContent === basemapError;
    basemapError = '';
    if (isErrorShown) setStatus('');
    if (drawSkipped || state.view === 'static') redraw();
    else animation.attach();
  });
  map.on('error', ({ error, sourceId }) => {
    console.error('Map error:', error?.message);
    if (!styleReady) {
      basemapError = 'The basemap did not load, so the map is empty. Your key must include the basemap.';
      setStatus('');
      // Play cannot start without a basemap.
      if (playWanted && !loading) timeBar.clear(state.view);
      playWanted = false;
      return;
    }
    if (failureShown) return;
    failureShown = true;
    setStatus(sourceId === 'weather'
      ? 'Some weather tiles did not load. Your key must include this product.'
      : 'Some of the basemap did not load.', true);
  });

  $('latest').onclick = () => selectStart(null);
  $('lapse').onchange = (event) => {
    state.hours = Number(event.target.value);
    refresh();
  };
  $('edit-palette').onclick = toggleEditor;
  $('palette').onchange = (event) => selectPalette(event.target.value);

  showStart();
  listPalettes().then((list) => {
    state.savedPalettes = list;
    if (state.entries) showPalettes();
  }).catch((error) => setStatus(error.message, true));
  refresh();
}

start().catch((error) => setStatus(`The app did not start: ${error.message}`, true));
