import test from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'America/Chicago';
const { formatLocal, formatUtc, localToUtcIso, loopStart, monthGrid } =
  await import('../../static/js/time.js');

// Months are 0 to 11, the same as in the JavaScript Date object.
test('local time becomes UTC, also on clock-change days', () => {
  assert.equal(localToUtcIso(2026, 2, 8, 1, 30), '2026-03-08T07:30:00Z');
  assert.equal(localToUtcIso(2026, 2, 8, 3, 30), '2026-03-08T08:30:00Z');
  assert.equal(localToUtcIso(2026, 10, 1, 3, 0), '2026-11-01T09:00:00Z');
  assert.equal(localToUtcIso(2026, 6, 4, 14, 0), '2026-07-04T19:00:00Z');
});

test('a loop to the latest instance starts some hours before it', () => {
  assert.equal(loopStart('2026-12-22T20:43:06Z', 3), '2026-12-22T17:43:06Z');
  assert.equal(loopStart('2026-12-22T01:00:00Z', 12), '2026-12-21T13:00:00Z');
});

test('times show the zone', () => {
  assert.match(formatLocal('2026-09-22T19:00:00Z'), /22 Sep 2026.*2:00\sPM CDT/);
  assert.match(formatLocal('2026-12-22T19:00:00Z'), /22 Dec 2026.*1:00\sPM CST/);
  assert.equal(formatUtc('2026-09-22T19:02:30Z'), '2026-09-22 19:02 UTC');
});

test('a month grid is 6 weeks from Sunday, also in clock-change months', () => {
  for (const month of [1, 2, 10]) {
    const days = monthGrid(2026, month);
    assert.equal(days.length, 42);
    assert.equal(days[0].getDay(), 0);
    assert.ok(days.some((d) => d.getMonth() === month && d.getDate() === 1));
    const labels = days.map((d) => `${d.getMonth()}-${d.getDate()}`);
    assert.equal(new Set(labels).size, 42);
  }
});
