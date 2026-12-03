import test from 'node:test';
import assert from 'node:assert/strict';
import {Doc} from '../public/js/common.js';

// A save that fails (here: nothing loaded yet) must not make every later save fail too.
test('a failed save does not block later saves', async () => {
  let stored = {score: 0};
  let revision = 1;
  let reachable = false;
  globalThis.fetch = async (url, options = {}) => {
    if (!reachable) throw new TypeError('offline');
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      stored = body.doc; revision += 1;
      return new Response(JSON.stringify({session: 's', revision, now: Date.now(), doc: stored}), {status: 200});
    }
    return new Response(JSON.stringify({session: 's', revision, now: Date.now(), doc: stored}), {status: 200});
  };
  const doc = new Doc('live', {onUnauthorized() {}});
  await assert.rejects(doc.commit(d => { d.score += 1; }));
  reachable = true;
  assert.equal(await doc.commit(d => { d.score += 2; }), true);
  assert.equal(stored.score, 2);
});
