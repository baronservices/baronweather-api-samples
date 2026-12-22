// Send a request to this app's own server.

/** Fetch JSON. On failure, throw an Error with the server's own message. */
export async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (response.ok) return response.status === 204 ? null : response.json();

  const body = await response.json().catch(() => ({}));
  const text = typeof body.detail === 'string' ? body.detail : `Request failed with ${response.status}.`;
  throw Object.assign(new Error(text), { status: response.status });
}
