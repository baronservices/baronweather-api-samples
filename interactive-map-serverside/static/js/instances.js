// Ask for the times at which a product has data.
//
// Baron calls each published image of a product an "instance". The instance
// time is part of every tile and image request.

import { fetchJson } from './api.js';

/** The newest instance, or the newest one at or before `at` (UTC). */
export async function getInstance({ product, config }, at) {
  const query = at ? `?${new URLSearchParams({ at })}` : '';
  return (await fetchJson(`/api/instance/${product}/${config}${query}`)).time;
}

/** Every instance from `start` (UTC) to `hours` later, oldest first. */
export async function getPeriod({ product, config }, start, hours) {
  const query = new URLSearchParams({ start, hours });
  return (await fetchJson(`/api/instances/${product}/${config}?${query}`)).times;
}
