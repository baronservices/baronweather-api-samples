// A calendar for the start time. The user picks a local time, and the app
// uses UTC.

import { formatUtc, localToUtcIso, monthGrid } from './time.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const YEARS_BACK = 10;

const dayName = new Intl.DateTimeFormat('en-US', { dateStyle: 'full' });
const pad = (n) => String(n).padStart(2, '0');
const sameDay = (a, b) => a.toDateString() === b.toDateString();

export function createCalendar(button, popup, { onSelect }) {
  popup.innerHTML = `
    <div class="pair">
      <select name="month" aria-label="Month">${MONTHS.map((name, i) => `<option value="${i}">${name}</option>`).join('')}</select>
      <select name="year" aria-label="Year"></select>
    </div>
    <table><thead><tr>${['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d) => `<th scope="col">${d}</th>`).join('')}</tr></thead><tbody></tbody></table>
    <label class="time">Time <input type="time" name="time" required></label>
    <p></p>
    <button class="main">Set start time</button>`;
  const find = (selector) => popup.querySelector(selector);
  const [month, year, body, time, note, set] =
    ['[name=month]', '[name=year]', 'tbody', '[name=time]', 'p', '.main'].map(find);

  const thisYear = new Date().getFullYear();
  for (let y = thisYear; y >= thisYear - YEARS_BACK; y--) year.add(new Option(y, y));

  let day = new Date(); // The selected day. Its clock time has no meaning.

  function selectedIso() {
    const [hour, minute] = time.value.split(':').map(Number);
    return localToUtcIso(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute);
  }

  function render() {
    const now = new Date();
    month.value = day.getMonth();
    year.value = day.getFullYear();
    const days = monthGrid(day.getFullYear(), day.getMonth());
    body.replaceChildren(...Array.from({ length: 6 }, (_, week) => {
      const row = document.createElement('tr');
      row.append(...days.slice(week * 7, week * 7 + 7).map((date) => {
        const cell = document.createElement('td');
        const pick = document.createElement('button');
        pick.type = 'button';
        pick.textContent = date.getDate();
        pick.setAttribute('aria-label', dayName.format(date));
        pick.setAttribute('aria-pressed', sameDay(date, day));
        pick.tabIndex = sameDay(date, day) ? 0 : -1;
        pick.className = date.getMonth() === day.getMonth() ? '' : 'other';
        pick.disabled = date > now;
        pick.onclick = () => moveTo(date, true);
        cell.append(pick);
        return cell;
      }));
      return row;
    }));
    showUtc();
  }

  function showUtc() {
    const iso = time.value ? selectedIso() : null;
    const future = iso && Date.parse(iso) > Date.now();
    note.textContent = !iso ? 'Enter a time.' : future ? 'This time is in the future.' : formatUtc(iso);
    set.disabled = !iso || future;
  }

  function moveTo(date, focus = false) {
    const now = new Date();
    const oldest = new Date(thisYear - YEARS_BACK, 0, 1);
    day = date > now ? now : date < oldest ? oldest : date;
    render();
    if (focus) body.querySelector('[aria-pressed=true]').focus();
  }

  /** The same day in another month, or the last day of a shorter month. */
  function moveToMonth(y, m, focus) {
    const last = new Date(y, m + 1, 0).getDate();
    moveTo(new Date(y, m, Math.min(day.getDate(), last)), focus);
  }

  month.onchange = year.onchange = () => moveToMonth(Number(year.value), Number(month.value));
  time.oninput = showUtc;
  set.onclick = () => {
    onSelect(selectedIso());
    popup.hidePopover();
  };
  body.onkeydown = (event) => {
    const [y, m, d] = [day.getFullYear(), day.getMonth(), day.getDate()];
    const days = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    const months = { PageUp: -1, PageDown: 1 }[event.key];
    if (days) moveTo(new Date(y, m, d + days), true);
    else if (months) {
      const target = new Date(y, m + months, 1);
      moveToMonth(target.getFullYear(), target.getMonth(), true);
    } else return;
    event.preventDefault();
  };

  button.popoverTargetElement = popup;
  popup.addEventListener('toggle', ({ newState }) => {
    button.setAttribute('aria-expanded', newState === 'open');
    if (newState !== 'open') return;
    render(); // The page can be open since yesterday.
    const box = button.getBoundingClientRect();
    const left = Math.min(box.left, innerWidth - popup.offsetWidth - 8);
    const top = Math.min(box.bottom + 6, innerHeight - popup.offsetHeight - 8);
    popup.style.left = `${Math.max(8, left)}px`;
    popup.style.top = `${Math.max(8, top)}px`;
    body.querySelector('[aria-pressed=true]').focus();
  });

  return {
    /** Show this time (UTC) as the selected one. */
    set(iso) {
      const date = new Date(iso);
      day = date;
      time.value = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
      render();
    },
  };
}
