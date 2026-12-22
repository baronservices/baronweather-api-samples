// Small helpers for page elements.

/** Make an element. Text goes through textContent, so it is never HTML. */
export function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

/** A button with a drawn X. */
export function closeButton(label, onclick) {
  const button = make('button', { className: 'icon', title: label, onclick });
  button.setAttribute('aria-label', label);
  button.innerHTML = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M1 1L11 11M11 1L1 11"/></svg>';
  return button;
}

/** Fill an element with radio buttons. CSS shows them as tabs or segments. */
export function addRadios(container, options, selected, onChange) {
  container.replaceChildren(...options.map(([value, text]) => {
    const input = make('input', { type: 'radio', name: container.id, value, checked: value === selected });
    input.onchange = () => onChange(value);
    return make('label', {}, input, text);
  }));
}

export function selectRadio(container, value) {
  for (const input of container.querySelectorAll('input')) input.checked = input.value === value;
}

/** Draw the colors from index `first` to `last` on a canvas, one pixel each. */
export function drawStrip(canvas, table, { first, last }) {
  canvas.width = last - first + 1;
  canvas.height = 1;
  const colors = table.slice(first * 4, (last + 1) * 4);
  canvas.getContext('2d').putImageData(new ImageData(colors, canvas.width, 1), 0, 0);
}

/** About `count` indexes, evenly spread from `first` to `last`. */
export function spread({ first, last }, count) {
  const steps = Math.min(count - 1, last - first);
  if (!steps) return [first];
  return Array.from({ length: steps + 1 }, (_, i) => Math.round(first + ((last - first) * i) / steps));
}
