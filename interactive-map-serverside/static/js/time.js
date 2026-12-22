// Convert and show times. The API uses UTC, for example 2026-12-22T20:43:06Z.
// The user selects a time in the time zone of the computer.

/** The API format has no milliseconds. */
export const toApiTime = (date) => `${date.toISOString().slice(0, 19)}Z`;

/** `month` is 0 to 11, the same as in the Date object. */
export function localToUtcIso(year, month, day, hour, minute) {
  return toApiTime(new Date(year, month, day, hour, minute));
}

const pad = (n) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const clock = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

/** "22 Dec 2026, 2:43 PM CST" */
export function formatLocal(iso) {
  const date = new Date(iso);
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${clock.format(date)}`;
}

/** "2026-12-22 20:43 UTC" */
export function formatUtc(iso) {
  const date = new Date(iso);
  return `${iso.slice(0, 10)} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

/** The start of a loop that ends at the latest instance. */
export function loopStart(latestIso, hours) {
  return toApiTime(new Date(Date.parse(latestIso) - hours * 3600 * 1000));
}

/** The 42 days that a calendar shows for a month, from a Sunday. */
export function monthGrid(year, month) {
  const offset = new Date(year, month, 1).getDay();
  // Date accepts a day below 1 or above the month length, and corrects it.
  return Array.from({ length: 42 }, (_, i) => new Date(year, month, 1 - offset + i));
}
