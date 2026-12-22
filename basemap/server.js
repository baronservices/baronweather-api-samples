// Serves index.html and signs the basemap requests, so the secret stays out of the browser.
import http from 'node:http';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

const CDN = 'https://cdnmaps.velocityweather.com/';
const PORT = 8788;
const PAGE = new URL('index.html', import.meta.url);
const ENV_FILE = new URL('.env', import.meta.url);

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE); // shell variables win
const { BARON_API_KEY: key, BARON_API_SECRET: secret } = process.env;
if (!key || !secret) {
  console.error('Missing credentials: copy env.example to .env and fill it in.');
  process.exit(1);
}

// sig = url-safe base64 of HMAC-SHA1(secret, "<key>:<ts>")
function signedHeaders() {
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha1', secret).update(`${key}:${ts}`).digest('base64')
    .replaceAll('+', '-').replaceAll('/', '_');
  return { 'X-VW-key': key, 'X-VW-sig': sig, 'X-VW-ts': String(ts) };
}

http.createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  // Only answer to our own address, so another website cannot use this server.
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return res.writeHead(403).end();
  if (path === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(readFileSync(PAGE));
  if (!path.startsWith('/basemap/')) return res.writeHead(404).end();
  try {
    const upstream = await fetch(CDN + path.slice('/basemap/'.length), {
      headers: signedHeaders(), redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    const body = Buffer.from(await upstream.arrayBuffer());
    if (!upstream.ok) console.error(`${upstream.status} ${path}`);
    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
    }).end(body);
  } catch (err) {
    console.error(`502 ${path} (${err.name})`);
    res.writeHead(502).end();
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Map on http://localhost:${PORT}/`));
