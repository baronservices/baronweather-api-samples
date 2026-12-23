// The color picker: a small window with a color wheel and RGB fields.

import { colorToWheel, hsvToRgb, rgbToHsv, wheelToColor } from './color.js';
import { closeButton, make } from './dom.js';
import { toHex, toRgba } from './palettes.js';

const MARGIN = 8;
const KEY_STEPS = {
  ArrowLeft: { h: -3 }, ArrowRight: { h: 3 }, ArrowDown: { s: -0.03 }, ArrowUp: { s: 0.03 },
};

/** `onChange` gets each new color as '#rrggbbaa'. */
export function createColorPicker(parent, { onChange, onRemove }) {
  const element = make('div', { className: 'picker', popover: 'auto' });
  element.setAttribute('role', 'dialog');
  element.setAttribute('aria-label', 'Color');
  element.innerHTML = `
    <header><h3 data-id="title"></h3></header>
    <div class="colors">
      <div class="wheel" data-id="wheel" tabindex="0" role="slider" aria-label="Hue and saturation"
        aria-valuemin="0" aria-valuemax="360"><i></i></div>
      <div class="fields">
        <label>R <input type="number" data-id="r" min="0" max="255"></label>
        <label>G <input type="number" data-id="g" min="0" max="255"></label>
        <label>B <input type="number" data-id="b" min="0" max="255"></label>
        <label>Hex <input type="text" data-id="hex" maxlength="7" spellcheck="false"></label>
      </div>
    </div>
    <label class="stack">Brightness <input type="range" data-id="brightness" min="0" max="100"></label>
    <label class="stack"><span data-id="opacity-text"></span>
      <input type="range" data-id="opacity" min="0" max="255"></label>
    <button data-id="remove">Delete color</button>`;
  const ui = {};
  for (const part of element.querySelectorAll('[data-id]')) ui[part.dataset.id] = part;
  element.querySelector('header').append(closeButton('Close the color picker', () => element.hidePopover()));
  parent.append(element);

  let hsv = { h: 0, s: 0, v: 0 };
  let opacity = 255;

  function render() {
    const rgb = hsvToRgb(hsv);
    const { x, y } = colorToWheel(hsv);
    ui.wheel.style.setProperty('--x', `${50 + 50 * x}%`);
    ui.wheel.style.setProperty('--y', `${50 + 50 * y}%`);
    ui.wheel.style.setProperty('--dark', 1 - hsv.v);
    ui.wheel.style.setProperty('--color', toHex(rgb));
    ui.wheel.setAttribute('aria-valuenow', Math.round(hsv.h));
    ui.wheel.setAttribute('aria-valuetext',
      `Hue ${Math.round(hsv.h)} degrees, saturation ${Math.round(hsv.s * 100)}%`);

    // Do not change the field in which the user types.
    const show = (field, value) => { if (field !== document.activeElement) field.value = value; };
    [ui.r, ui.g, ui.b].forEach((field, i) => show(field, rgb[i]));
    show(ui.hex, toHex(rgb));
    ui.brightness.value = Math.round(hsv.v * 100);
    ui.opacity.value = opacity;
    ui['opacity-text'].textContent = `Opacity: ${Math.round(opacity / 2.55)}%`;
  }

  function change(changes) {
    hsv = { ...hsv, ...changes };
    render();
    onChange(toHex([...hsvToRgb(hsv), opacity]));
  }

  ui.wheel.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    ui.wheel.focus();
    ui.wheel.setPointerCapture(event.pointerId);
    const pick = ({ clientX, clientY }) => {
      const box = ui.wheel.getBoundingClientRect();
      const radius = box.width / 2;
      const place = wheelToColor((clientX - box.left) / radius - 1, (clientY - box.top) / radius - 1);
      // Black has the same look at each place on the wheel, so add light.
      change({ ...place, v: hsv.v || 1 });
    };
    pick(event);
    ui.wheel.onpointermove = pick;
    ui.wheel.onpointerup = ui.wheel.onpointercancel = () => { ui.wheel.onpointermove = null; };
  };
  ui.wheel.onkeydown = (event) => {
    const step = KEY_STEPS[event.key];
    if (!step) return;
    event.preventDefault();
    change({
      h: (hsv.h + (step.h ?? 0) + 360) % 360,
      s: Math.max(0, Math.min(1, hsv.s + (step.s ?? 0))),
    });
  };
  for (const field of [ui.r, ui.g, ui.b]) {
    field.oninput = () => {
      const rgb = [ui.r, ui.g, ui.b].map((input) => (input.value === '' ? NaN : Number(input.value)));
      if (rgb.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) change(rgbToHsv(rgb));
    };
    field.onblur = render;
  }
  ui.hex.oninput = () => {
    if (/^#[0-9a-f]{6}$/i.test(ui.hex.value)) change(rgbToHsv(toRgba(ui.hex.value)));
  };
  ui.hex.onblur = render;
  ui.brightness.oninput = () => change({ v: Number(ui.brightness.value) / 100 });
  ui.opacity.oninput = () => {
    opacity = Number(ui.opacity.value);
    change({});
  };
  ui.remove.onclick = () => {
    element.hidePopover();
    onRemove();
  };

  /** Below the handle, or beside the editor if there is not enough space. */
  function arrange(handle) {
    const box = handle.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = element;
    const below = box.bottom + 24;
    const fits = below + height + MARGIN <= innerHeight;
    const left = fits ? box.left + (box.width - width) / 2
      : parent.getBoundingClientRect().left - width - MARGIN;
    const limit = (value, max) => Math.max(MARGIN, Math.min(max - MARGIN, value));
    element.style.left = `${limit(left, innerWidth - width)}px`;
    element.style.top = `${limit(below, innerHeight - height)}px`;
  }

  return {
    /** Show the present color. The editor calls this for each change. */
    update({ title, color, canRemove }) {
      ui.title.textContent = title;
      ui.remove.disabled = !canRemove;
      const [r, g, b, a] = toRgba(color);
      // Gray has no hue. Keep the last hue if the color did not change.
      if (toHex(hsvToRgb(hsv)) !== toHex([r, g, b])) hsv = rgbToHsv([r, g, b]);
      opacity = a;
      render();
    },
    open(handle, { focus = false } = {}) {
      element.showPopover();
      arrange(handle);
      if (focus) ui.wheel.focus();
    },
    close: () => element.hidePopover(),
  };
}
