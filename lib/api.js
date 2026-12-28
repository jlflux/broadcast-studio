import {DEFAULT_DOCS} from './defaults.js';
import {equal, fanKey, feedKey, operatorSession, overlayKey, sessionCookie} from './auth.js';
import {FAN_IMAGES, fanImage, fanPacket} from './fans.js';
import {applyFeed, readings} from './feed.js';
import {notePlays, snapshot} from '../public/js/plays.js';
import {neonStore} from './store.js';
import {extractImages, hasInlineImages, imageKey} from './images.js';
import {LIMITS, docKind, validDoc, validLive} from './validate.js';

const SESSION = 'studio-v1';
const HEADERS = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'};
const OVERLAY_KEYS = ['live', 'ticker'];

function json(value, status = 200, additional = {}) {
  return Response.json(value, {status, headers: {...HEADERS, ...additional}});
}

async function readJson(request, limit) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json') || !request.body) {
    throw new SyntaxError('Expected JSON.');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  for (;;) {
    const {done, value} = await reader.read();
    if (done) return JSON.parse(text + decoder.decode());
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw new RangeError('That is too much data to save. Use smaller images.');
    }
    text += decoder.decode(value, {stream: true});
  }
}

async function readText(request, limit) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, text = '';
  for (;;) {
    const {done, value} = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > limit) { await reader.cancel(); throw new RangeError('Too much data.'); }
    text += decoder.decode(value, {stream: true});
  }
}

const fallback = key => DEFAULT_DOCS[key]?.() ?? null;
const packet = (key, entry) => ({session: SESSION, key, revision: entry?.revision ?? 0, now: Date.now(), doc: entry?.doc ?? fallback(key)});

async function defaultStore(env) {
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  if (!url) return null;
  return neonStore(url);
}

// Docs saved before images moved out still carry data: URLs. The first read
// moves them out and saves the slimmer doc (bumping its revision once).
async function slim(store, docs) {
  for (const [key, entry] of Object.entries(docs)) {
    if (!entry || key.startsWith('photo:') || !hasInlineImages(entry.doc)) continue;
    const doc = structuredClone(entry.doc);
    await extractImages(doc, store);
    const saved = await store.write(key, entry.revision, doc);
    if (saved) docs[key] = {revision: saved, doc};
  }
  return docs;
}

// A plain-language reason for a database failure (no passwords or hosts in it),
// so the control panel can say what to fix instead of only "unavailable".
export function databaseTrouble(error) {
  const code = String(error?.code || '');
  if (code === 'ER_DBACCESS_DENIED_ERROR') {
    return 'The username and password work, but that user can\'t open a database by that name. Check DB_NAME (including the u123…_ part) and that this user belongs to that database in Hostinger, then restart the app.';
  }
  if (['ER_ACCESS_DENIED_ERROR', 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR'].includes(code)) {
    return 'The database refused the username or password. Check DB_USER and DB_PASSWORD (Hostinger names start with u123…_), then restart the app.';
  }
  if (code === 'ER_BAD_DB_ERROR') return 'There is no database by that name. Check DB_NAME (including the u123…_ part), then restart the app.';
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'PROTOCOL_CONNECTION_LOST'].includes(code)) {
    return 'Could not reach the database server. On Hostinger use DB_HOST 127.0.0.1 and DB_PORT 3306, then restart the app.';
  }
  if (code === 'ER_TABLEACCESS_DENIED_ERROR') return 'The database user can\'t create or use tables. Give the user full rights to the database in Hostinger.';
  return 'The studio database is temporarily unavailable.';
}

export function handler(route, env = process.env, makeStore = defaultStore) {
  return {async fetch(request) {
    try {
      const password = env.SCOREBUG_ADMIN_PASSWORD;
      if (!password || password.length < 20) return json({error: 'Set a SCOREBUG_ADMIN_PASSWORD of at least 20 characters.'}, 503);
      const method = request.method;
      const url = new URL(request.url);
      if (route !== 'feed' && method === 'POST' && request.headers.get('Origin') !== url.origin) {
        return json({error: 'Open the operator panel directly.'}, 403);
      }
      const isOperator = operatorSession(request, password);

      if (route === 'session') {
        if (method === 'GET') return isOperator
          ? json({overlayKey: overlayKey(password), feedKey: feedKey(password), fanKey: fanKey(password)}) : json({error: 'Sign in to run the studio.'}, 401);
        if (method !== 'POST') return json({error: 'Method not allowed.'}, 405);
        const action = await readJson(request, 4096);
        if (action?.signOut === true && isOperator) return json({}, 200, {'Set-Cookie': sessionCookie(request, password, true)});
        if (typeof action?.password !== 'string' || !equal(action.password, password)) {
          return json({error: 'Incorrect password.'}, 401);
        }
        return json({}, 200, {'Set-Cookie': sessionCookie(request, password)});
      }

      const store = await makeStore(env);
      if (!store) return json({error: 'Connect a Neon database or set DATABASE_URL.'}, 503);

      if (route === 'img') {
        // Images by content hash. Anyone with the link may load it (it's on
        // air anyway), and it never changes, so browsers and the CDN keep it.
        if (method !== 'GET') return json({error: 'Method not allowed.'}, 405);
        const hash = url.searchParams.get('h') || url.pathname.split('/').pop();
        if (!/^[A-Za-z0-9_-]{20,64}$/.test(hash)) return json({error: 'Not found.'}, 404);
        const image = (await store.read([imageKey(hash)]))[imageKey(hash)]?.doc;
        if (!image) return json({error: 'Not found.'}, 404);
        return new Response(Buffer.from(image.data, 'base64'), {headers: {'Content-Type': image.type,
          'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"}});
      }

      if (route === 'feed') {
        // Scoreboard camera feed (ScoreSight "Send out API requests"). The key in
        // the URL or an Authorization header is the credential; no cookie.
        const key = request.headers.get('Authorization') || 'Bearer ' + (url.searchParams.get('key') || '');
        if (!equal(key, 'Bearer ' + feedKey(password))) return json({error: 'Use the feed URL from the control panel.'}, 401);
        let body = null;
        if (method === 'POST' || method === 'PUT') {
          const text = await (await readText(request, 64_000));
          try { body = text ? JSON.parse(text) : null; }
          catch { return json({error: 'Send JSON: in ScoreSight set the encoding to "JSON (Full)" or "JSON (Simple key-value)".'}, 415); }
        } else if (method !== 'GET') return json({error: 'Method not allowed.'}, 405);
        const values = readings(body, method === 'GET' ? url.searchParams : null);
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const current = (await slim(store, await store.read(['live']))).live;
          const doc = structuredClone(current?.doc ?? fallback('live'));
          const before = snapshot(doc);
          const changed = applyFeed(doc, values, Date.now());
          if (!changed) return json({ok: true, applied: false});
          notePlays(before, doc, Date.now());
          if (!validLive(doc)) return json({error: 'Those readings could not be applied.'}, 400);
          if (await store.write('live', current?.revision ?? 0, doc)) return json({ok: true, applied: doc.feed.enabled});
        }
        return json({error: 'The scorebug is busy. The next reading will catch up.'}, 409);
      }

      if (route === 'fans') {
        // Public fan page. Fans' phones poll this, so let the CDN answer most of
        // them: a packet is at most a couple of seconds old.
        if (method !== 'GET') return json({error: 'Method not allowed.'}, 405);
        const key = url.searchParams.get('k') || '';
        if (!equal(key, fanKey(password))) return json({error: "That fan page link isn't right."}, 404);
        const keys = ['live', 'stats'];
        const docs = await slim(store, await store.read(keys));
        const live = docs.live?.doc ?? fallback('live');
        const img = url.searchParams.get('img');
        if (img) {
          const image = FAN_IMAGES.includes(img) ? fanImage(live, img) : null;
          if (!image) return json({error: 'Not found.'}, 404);
          return new Response(image.bytes, {headers: {'Content-Type': image.type, 'Cache-Control': 'public, max-age=86400, immutable',
            'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"}});
        }
        const body = fanPacket(live, docs.stats?.doc ?? fallback('stats'), key);
        return json(body, 200, {'Cache-Control': 'public, max-age=1, s-maxage=2, stale-while-revalidate=4'});
      }

      if (route === 'overlay') {
        if (method !== 'GET') return json({error: 'Method not allowed.'}, 405);
        const key = request.headers.get('Authorization') || 'Bearer ' + (url.searchParams.get('key') || '');
        if (!equal(key, 'Bearer ' + overlayKey(password))) return json({error: 'An OBS overlay link is required.'}, 401);
        if (url.searchParams.get('doc') === 'gamecast') {
          // The gamecast OBS page (/gamecast?output=1) reads its own doc with the same overlay key.
          const revisions = await store.revisions(['gamecast']);
          const version = `${SESSION}/g${revisions.gamecast ?? 0}`;
          if (request.headers.get('X-Doc-Version') === version) return new Response(null, {status: 204, headers: HEADERS});
          const docs = await slim(store, await store.read(['gamecast']));
          return json({session: SESSION, revision: `g${docs.gamecast?.revision ?? 0}`, now: Date.now(), gamecast: docs.gamecast?.doc ?? fallback('gamecast')});
        }
        if (url.searchParams.get('doc') === 'scoresheet') {
          // The broadcasters' scoresheet link (/scoresheet#key=…) reads tonight's
          // game: the scorebug, the stat keeper, and the two teams' saved
          // basketball rosters (for season stats). Nothing else in the library.
          const keys = ['live', 'stats', 'library'];
          const revisions = await store.revisions(keys);
          const version = `${SESSION}/s${keys.map(k => revisions[k] ?? 0).join('.')}`;
          if (request.headers.get('X-Doc-Version') === version) return new Response(null, {status: 204, headers: HEADERS});
          const docs = await slim(store, await store.read(keys));
          const live = docs.live?.doc ?? fallback('live');
          const library = docs.library?.doc ?? fallback('library');
          const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
          // Same lookup as public/js/teams.js: the saved team the side was loaded
          // from (libId), its linked roster, else an older roster saved by name
          // when only one team has that name.
          const rosters = live.teams.map(team => {
            const teams = library.teams || [];
            const named = teams.filter(t => same(t.name, team.name));
            const saved = teams.find(t => t.id && t.id === team.libId) ||
              named.find(t => t.sport === 'basketball') || named.find(t => !t.sport) || named[0];
            const list = library.rosters || [];
            return (saved && list.find(r => r.teamId === saved.id && r.sport === 'basketball')) ||
              (named.length <= 1 ? list.find(r => !r.teamId && r.sport === 'basketball' && same(r.name, team.name)) : null) || null;
          });
          return json({session: SESSION, revision: `s${keys.map(k => docs[k]?.revision ?? 0).join('.')}`, now: Date.now(),
            live, stats: docs.stats?.doc ?? fallback('stats'), rosters});
        }
        const revisions = await store.revisions(OVERLAY_KEYS);
        const version = `${SESSION}/${revisions.live ?? 0}.${revisions.ticker ?? 0}`;
        if (request.headers.get('X-Doc-Version') === version) return new Response(null, {status: 204, headers: HEADERS});
        const docs = await slim(store, await store.read(OVERLAY_KEYS));
        return json({session: SESSION, revision: `${docs.live?.revision ?? 0}.${docs.ticker?.revision ?? 0}`, now: Date.now(),
          live: docs.live?.doc ?? fallback('live'), ticker: docs.ticker?.doc ?? fallback('ticker')});
      }

      // route === 'doc'
      if (!isOperator) return json({error: 'Sign in to run the studio.'}, 401);
      if (method === 'GET') {
        const key = url.searchParams.get('key') || '';
        const kind = docKind(key);
        if (!kind) return json({error: 'Unknown document.'}, 404);
        const revisions = await store.revisions([key]);
        if (request.headers.get('X-Doc-Version') === `${SESSION}/${revisions[key] ?? 0}`) {
          return new Response(null, {status: 204, headers: HEADERS});
        }
        const docs = await slim(store, await store.read([key]));
        if (kind === 'photo' && !docs[key]) return json({error: 'Photo not found.'}, 404);
        return json(packet(key, docs[key]));
      }
      if (method !== 'POST') return json({error: 'Method not allowed.'}, 405);
      const body = await readJson(request, Math.max(...Object.values(LIMITS)) + 4096);
      const key = body?.key;
      const kind = docKind(key);
      if (!kind) return json({error: 'Unknown document.'}, 404);
      if (JSON.stringify(body.doc).length > LIMITS[kind]) return json({error: 'That is too much data to save. Use smaller images.'}, 413);
      if (!Number.isSafeInteger(body.revision) || body.revision < 0 || !validDoc(kind, body.doc)) {
        return json({error: 'That change could not be saved. Reload the page and try again.'}, 400);
      }
      if (kind !== 'photo' && body.session === SESSION) await extractImages(body.doc, store);
      const saved = body.session === SESSION && await store.write(key, body.revision, body.doc);
      if (saved) return json(packet(key, {revision: saved, doc: body.doc}));
      const current = await slim(store, await store.read([key]));
      return json(packet(key, current[key]), 409);
    } catch (error) {
      if (error instanceof RangeError) return json({error: error.message}, 413);
      if (error instanceof SyntaxError) return json({error: 'That change could not be read.'}, 400);
      console.error('Studio request failed', error?.code ?? error?.name, error?.message);
      return json({error: databaseTrouble(error)}, 503);
    }
  }};
}
