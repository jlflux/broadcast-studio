// Runs only when a MySQL/MariaDB test database is given:
//   MYSQL_TEST_URL=mysql://user:pass@127.0.0.1:3306/dbname npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {mysqlStore} from '../lib/store.js';

const url = process.env.MYSQL_TEST_URL;

test('MySQL store: create, read, revision checks, remove', {skip: !url && 'set MYSQL_TEST_URL to run'}, async () => {
  const store = await mysqlStore(url);
  const key = 'test:' + Date.now();
  assert.equal(await store.write(key, 0, {score: [1, 2], name: 'Homewood — “Patriots”'}), 1);
  assert.equal(await store.write(key, 0, {score: [9, 9]}), null, 'second create loses');
  assert.deepEqual(await store.read([key, 'missing']), {[key]: {revision: 1, doc: {score: [1, 2], name: 'Homewood — “Patriots”'}}});
  assert.equal(await store.write(key, 1, {score: [3, 2]}), 2);
  assert.equal(await store.write(key, 1, {score: [7, 7]}), null, 'stale revision loses');
  assert.deepEqual(await store.revisions([key]), {[key]: 2});
  // Two saves racing on the same revision: exactly one wins.
  const results = await Promise.all([store.write(key, 2, {a: 1}), store.write(key, 2, {b: 1})]);
  assert.equal(results.filter(Boolean).length, 1);
  await store.remove(key);
  assert.deepEqual(await store.read([key]), {});
  assert.deepEqual(await store.read([]), {});
  await store.close();
});
