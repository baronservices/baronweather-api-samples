// The value at one place on the map.
//
// Radar and visibility have a point endpoint, which returns a value and a
// unit. For the other products, ask WMS for a grayscale image of 1 x 1 pixel.
// That pixel is the index into the color table. It is not a physical value.

import { fetchJson } from './api.js';
import { closeButton, make } from './dom.js';
import { pixelBox } from './geometry.js';
import { decodeIndexes } from './recolor.js';
import { formatLocal, formatUtc } from './time.js';

async function getValue({ product, config }, time, { lat, lng }, signal) {
  const query = new URLSearchParams({ lat, lon: lng });
  const url = `/api/point/${product}/${config}/${encodeURIComponent(time)}?${query}`;
  return fetchJson(url, { signal });
}

async function getIndex({ product, config }, time, { lat, lng }, signal) {
  const query = new URLSearchParams({
    time, bbox: pixelBox(lng, lat), width: 1, height: 1, grayscale: 1,
  });
  const response = await fetch(`/api/wms/${product}/${config}?${query}`, { signal });
  if (!response.ok) throw new Error(`The point query failed with ${response.status}.`);
  return (await decodeIndexes(await response.blob())).indexes[0];
}

/**
 * `getState` gives { product, time, table }: the product and time on the map,
 * and the present colors. `onQuery` runs before each query.
 */
export function createPointQuery(map, { getState, onQuery }) {
  let enabled = false;
  let popup = null;
  let request = null;
  let showResult = null; // Draws the last result again, with the present colors.

  function close() {
    request?.abort();
    request = null;
    showResult = null;
    popup?.remove();
    popup = null;
  }

  function resultFor(answer) {
    if (typeof answer !== 'number') {
      return answer.value === null
        ? [make('strong', { textContent: 'No data here' })]
        : [make('strong', { textContent: `${answer.value} ${answer.units ?? ''}` })];
    }
    // The published colors show where there is no data. The user's own palette
    // can make an index with data transparent.
    const { published, table } = getState();
    if (published?.[answer * 4 + 3] === 0) return [make('strong', { textContent: 'No data here' })];
    const [red, green, blue, alpha] = table?.slice(answer * 4, answer * 4 + 4) ?? [0, 0, 0, 0];
    const swatch = make('i', { className: 'swatch' });
    swatch.style.setProperty('--color', `rgb(${red} ${green} ${blue} / ${alpha / 255})`);
    return [
      make('strong', {}, swatch, String(answer)),
      make('p', { textContent: 'Pixel index, not a physical value' }),
    ];
  }

  async function query(position) {
    if (!enabled) return;
    onQuery(); // This stops the animation, so read the time after it.
    const { product, time } = getState();
    if (!time) return;
    close();

    // Past 180 degrees, the map gives a longitude such as 190. Use -170.
    const place = position.wrap();
    const result = make('div', { className: 'result', textContent: 'Loading' });
    result.setAttribute('role', 'status');
    popup = new maplibregl.Popup({ closeOnClick: false, closeButton: false, maxWidth: 'none', focusAfterOpen: false })
      .setLngLat(position)
      .setDOMContent(make('div', {},
        closeButton('Close the point query', close),
        result,
        make('p', { textContent: `${place.lat.toFixed(3)}, ${place.lng.toFixed(3)}` }),
        make('p', { textContent: formatLocal(time) }),
        make('p', { textContent: formatUtc(time) })))
      .addTo(map);

    const mine = new AbortController();
    request = mine;
    try {
      const ask = product.pointQuery ? getValue : getIndex;
      const answer = await ask(product, time, place, mine.signal);
      if (mine !== request) return;
      showResult = () => result.replaceChildren(...resultFor(answer));
      showResult();
    } catch (error) {
      if (mine !== request) return;
      result.classList.add('error');
      result.textContent = error.message;
    }
  }
  map.on('click', (event) => query(event.lngLat));
  // With the keyboard: move the map with the arrow keys, then press Enter.
  map.getCanvas().addEventListener('keydown', (event) => {
    if (event.key === 'Enter') query(map.getCenter());
  });

  return {
    setEnabled(value) {
      enabled = value;
      map.getContainer().classList.toggle('point-query', value);
      if (!value) close();
    },
    /** Use the present colors in the popup. */
    repaint: () => showResult?.(),
    close,
  };
}
