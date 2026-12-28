// The studio as one Node server. Two ways to run it:
//
// Laptop (no internet or database):
//   SCOREBUG_ADMIN_PASSWORD=... npm run local
//   Data is saved in ./data. Set HOST=0.0.0.0 to let tablets on the same
//   network reach the control panel and stat keeper (anyone on that network
//   who knows the password can then change the game).
//
// A web host with MySQL (Hostinger Business/Cloud and the like): set
//   SCOREBUG_ADMIN_PASSWORD, and either DB_HOST, DB_USER, DB_PASSWORD, DB_NAME
//   (DB_PORT optional) or DATABASE_URL=mysql://user:pass@host:3306/name.
//   It listens on PORT on every interface, and keeps everything in MySQL.
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {handler} from './lib/api.js';
import {fileStore, mysqlStore, sqlStore} from './lib/store.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
// PORT is usually a number; some launchers hand over a socket path instead.
const port = /^\d+$/.test(process.env.PORT || '') ? Number(process.env.PORT) : (process.env.PORT || 3000);
const mysqlUrl = /^mysql:\/\//.test(process.env.DATABASE_URL || '') ? process.env.DATABASE_URL : '';
const hosted = Boolean(mysqlUrl || process.env.DB_HOST);
// On a web host the platform's proxy forwards to PORT, so listen everywhere.
const host = process.env.HOST || (hosted ? '0.0.0.0' : '127.0.0.1');

// No top-level await: some hosts (LiteSpeed/Passenger-style launchers) load
// this file with require(), which can't wait. The store opens in the
// background and each request waits for it.
async function openStore() {
  if (hosted) {
    return mysqlStore(mysqlUrl || {
      host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
      user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    });
  }
  if (process.env.LOCAL_PG_URL) {
    const {default: pg} = await import('pg');
    const pool = new pg.Pool({connectionString: process.env.LOCAL_PG_URL});
    return sqlStore((text, params) => pool.query(text, params).then(result => result.rows));
  }
  return fileStore(path.join(root, 'data'));
}
const storeReady = openStore();
storeReady.catch(error => console.error('Could not open the database:', error.message));
if (hosted && !mysqlUrl && !(process.env.DB_USER && process.env.DB_NAME)) {
  console.error('DB_HOST is set but DB_USER / DB_PASSWORD / DB_NAME are missing: saving won\'t work until they are added.');
}

const env = {...process.env};
if (!env.SCOREBUG_ADMIN_PASSWORD || env.SCOREBUG_ADMIN_PASSWORD.length < 20) {
  // Keep running so the page can say what's wrong instead of the host showing a 503.
  console.error('Set SCOREBUG_ADMIN_PASSWORD (20+ characters), e.g.\n  SCOREBUG_ADMIN_PASSWORD=my-long-password-here npm run local');
}
const routes = Object.fromEntries(['doc', 'overlay', 'session', 'feed', 'fans', 'img'].map(route => [route, handler(route, env, () => storeReady)]));
const rewrites = {'/': '/control.html', '/control': '/control.html', '/mobile': '/control.html', '/overlay': '/overlay.html', '/stats': '/stats.html', '/gamecast': '/gamecast.html', '/spotting': '/spotting.html', '/scoresheet': '/scoresheet.html', '/login': '/login.html'};
const types = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain'};

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

http.createServer(async (request, response) => {
  try {
    // Behind a web host's proxy the browser talks https to the proxy and the
    // proxy talks http to us; X-Forwarded-Proto says which one the browser used,
    // so saves pass the same-site check and the login cookie is marked Secure.
    const proto = hosted && /^https\b/i.test(String(request.headers['x-forwarded-proto'] || '')) ? 'https' : 'http';
    const url = new URL(request.url, `${proto}://${request.headers.host}`);
    const api = url.pathname.match(/^\/api\/(doc|overlay|session|feed|fans|img)(?:\/[A-Za-z0-9_-]+)?$/);
    if (api) {
      const result = await routes[api[1]].fetch(new Request(url, {
        method: request.method, headers: request.headers,
        body: ['GET', 'HEAD'].includes(request.method) ? undefined : await body(request),
      }));
      response.writeHead(result.status, Object.fromEntries(result.headers));
      response.end(Buffer.from(await result.arrayBuffer()));
      return;
    }
    const page = /^\/fans(\/[A-Za-z0-9_-]*)?$/.test(url.pathname) ? '/fans.html' : rewrites[url.pathname];
    const file = path.normalize(path.join(publicDir, page || url.pathname));
    if (!file.startsWith(publicDir)) throw Object.assign(new Error(), {code: 'ENOENT'});
    const data = await readFile(file);
    response.writeHead(200, {'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache'});
    response.end(data);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' || error.code === 'EISDIR' ? 404 : 500);
    response.end();
  }
}).listen(...(typeof port === 'number' ? [port, host] : [port]), () => {
  console.log(`Studio running:\n  Control panel  http://localhost:${port}/control\n  Stat keeper    http://localhost:${port}/stats\n  Gamecast       http://localhost:${port}/gamecast\n  Spotting       http://localhost:${port}/spotting\n  Scoresheet     http://localhost:${port}/scoresheet\n  Fan page       (link in Setup → Fan page)`);
});
