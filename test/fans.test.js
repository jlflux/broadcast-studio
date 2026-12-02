import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {handler} from '../lib/api.js';
import {fileStore} from '../lib/store.js';
import {defaultLive} from '../lib/defaults.js';
import {fanKey} from '../lib/auth.js';
import {validLive} from '../lib/validate.js';

const password = 'test-password-long-enough-123';
const env = {SCOREBUG_ADMIN_PASSWORD: password};
const origin = 'http://studio.test';
const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function setup(mutate) {
  const store = fileStore(await mkdtemp(path.join(tmpdir(), 'studio-')));
  const api = route => handler(route, env, () => store);
  const login = await api('session').fetch(new Request(origin + '/api/session', {
    method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin}, body: JSON.stringify({password}),
  }));
  const cookie = login.headers.get('Set-Cookie').split(';')[0];
  const live = defaultLive();
  live.sport = 'basketball';
  live.teams[0].logo = LOGO;
  mutate(live);
  const saved = await api('doc').fetch(new Request(origin + '/api/doc', {
    method: 'POST', headers: {'Content-Type': 'application/json', Origin: origin, cookie},
    body: JSON.stringify({key: 'live', session: 'studio-v1', revision: 0, doc: live}),
  }));
  assert.equal(saved.status, 200);
  const session = await (await api('session').fetch(new Request(origin + '/api/session', {headers: {cookie}}))).json();
  return {api, session};
}

const fans = (api, query) => api('fans').fetch(new Request(origin + '/api/fans?' + query));

test('fan page: wrong key is refused, off shows nothing about the game', async () => {
  const {api, session} = await setup(live => { live.fans = {on: false, title: 'Secret', watchUrl: ''}; });
  assert.equal(session.fanKey, fanKey(password));
  assert.equal((await fans(api, 'k=nope')).status, 404);
  const off = await (await fans(api, 'k=' + session.fanKey)).json();
  assert.equal(off.on, false);
  assert.equal(off.teams, undefined);
  assert.equal(off.title, undefined);
});

test('fan page: on sends only the public game, logos by URL', async () => {
  const {api, session} = await setup(live => {
    live.fans = {on: true, title: 'Homewood vs. Mountain Brook', watchUrl: 'https://example.com/watch'};
    live.games.basketball.score = [31, 28];
    live.banner = {text: 'Private banner', until: 0, side: -1};
  });
  const response = await fans(api, 'k=' + session.fanKey);
  assert.match(response.headers.get('Cache-Control'), /s-maxage=2/);
  const packet = await response.json();
  assert.equal(packet.on, true);
  assert.deepEqual(packet.game.score, [31, 28]);
  assert.equal(packet.title, 'Homewood vs. Mountain Brook');
  const text = JSON.stringify(packet);
  for (const hidden of ['Private banner', 'overlayKey', 'feedKey', 'style', 'settings', 'data:image']) assert.ok(!text.includes(hidden), hidden);
  // Logos are saved out of the doc and linked by hash.
  assert.match(packet.teams[0].logo, /^\/api\/img\/[A-Za-z0-9_-]{20,64}$/);
  const logo = await api('img').fetch(new Request(origin + packet.teams[0].logo));
  assert.match(logo.headers.get('Cache-Control'), /immutable/);
  assert.equal(logo.status, 200);
  assert.equal(logo.headers.get('Content-Type'), 'image/png');
  assert.equal((await fans(api, `k=${session.fanKey}&img=team9`)).status, 404);
});

test('fan page settings are validated', () => {
  const live = defaultLive();
  live.fans = {on: true, title: 'Ok', watchUrl: 'https://example.com'};
  assert.ok(validLive(live));
  live.fans.watchUrl = 'javascript:alert(1)';
  assert.ok(!validLive(live));
  live.fans = {on: 'yes'};
  assert.ok(!validLive(live));
});
