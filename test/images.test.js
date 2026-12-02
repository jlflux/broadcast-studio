import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {handler} from '../lib/api.js';
import {fileStore} from '../lib/store.js';
import {defaultLive} from '../lib/defaults.js';

const password = 'test-password-long-enough-123';
const env = {SCOREBUG_ADMIN_PASSWORD: password};
const origin = 'http://studio.test';
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function setup() {
  const store = fileStore(await mkdtemp(path.join(tmpdir(), 'studio-')));
  const api = route => handler(route, env, () => store);
  const login = await api('session').fetch(new Request(origin + '/api/session', {
    method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify({password}),
  }));
  const cookie = login.headers.get('Set-Cookie').split(';')[0];
  return {store, api, cookie};
}

test('images are saved outside the doc and served with a long cache', async () => {
  const {store, api, cookie} = await setup();
  const live = defaultLive();
  live.teams[0].logo = LOGO;
  live.teams[1].logo = LOGO;
  live.style.brandLogo = LOGO;
  const saved = await api('doc').fetch(new Request(origin + '/api/doc', {
    method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin, cookie},
    body: JSON.stringify({key: 'live', session: 'studio-v1', revision: 0, doc: live}),
  }));
  assert.equal(saved.status, 200);
  const packet = await saved.json();
  const link = packet.doc.teams[0].logo;
  assert.match(link, /^\/api\/img\/[A-Za-z0-9_-]{20,64}$/);
  assert.equal(packet.doc.teams[1].logo, link);
  assert.ok(!JSON.stringify(packet.doc).includes('data:image'));
  // What the database keeps for live is the slim doc.
  assert.ok(!JSON.stringify((await store.read(['live'])).live.doc).includes('data:image'));
  const image = await api('img').fetch(new Request(origin + link));
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('Content-Type'), 'image/png');
  assert.match(image.headers.get('Cache-Control'), /max-age=31536000, immutable/);
  assert.equal((await api('img').fetch(new Request(origin + '/api/img/nope'))).status, 404);
});

test('docs saved with inline images are slimmed on first read', async () => {
  const {store, api, cookie} = await setup();
  const live = defaultLive();
  live.teams[0].logo = LOGO;
  await store.write('live', 0, live);
  const read = await api('doc').fetch(new Request(origin + '/api/doc?key=live', {headers: {cookie}}));
  const packet = await read.json();
  assert.equal(packet.revision, 2);
  assert.match(packet.doc.teams[0].logo, /^\/api\/img\//);
  assert.ok(!JSON.stringify((await store.read(['live'])).live.doc).includes('data:image'));
});
