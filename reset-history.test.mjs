import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeHistory, publishHistory } from './reset-history.mjs';
import { readPublished, localStore } from './reset-storage.mjs';
import upcoming from './public/reset-catalog.js';

const notice = {
  id: '2136995950824673692', sourceUrl: 'https://x.com/thsottiaux/status/2136995950824673692',
  postedAt: '2026-12-27T01:21:52Z', resetAt: '2026-12-28T00:00:00Z',
  text: 'Tomorrow by 4pm PST.', precision: 'approximate', status: 'scheduled',
};
const minute = value => Date.parse(value) / 60000;
test('Git corrects a duplicate, preserves multi-reset posts and withdrawal history', () => {
  const correction = { ...notice, resetAt: '2026-12-28T01:00:00Z' };
  const second = { ...notice, id: notice.id + '-2', resetAt: '2026-12-29T01:00:00Z' };
  const withdrawn = { ...correction, postedAt: '2026-12-27T05:00:00Z', status: 'withdrawn',
    sourceUrl: 'https://x.com/thsottiaux/status/2136995950824673693' };
  assert.deepEqual(mergeHistory([correction, second, withdrawn], [notice, notice]), [correction, second, withdrawn]);
  assert.deepEqual(mergeHistory([second], [notice]), [second]);
  const history = mergeHistory([withdrawn], [notice, notice]);
  assert.deepEqual(history, [notice, withdrawn]);
  assert.equal(upcoming(history, minute('2026-12-27T04:00Z')).length, 1);
  assert.deepEqual(upcoming(history, minute('2026-12-27T06:00Z')), []);
});

const item = { ...notice, id: '2136995950824673693', sourceUrl: notice.sourceUrl.slice(0, -1) + '3' };

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'resetwise-'));
  const automatic = localStore(join(dir, 'auto.json'));
  const snapshot = localStore(join(dir, 'snapshot.json'));
  const published = key => localStore(join(dir, key));
  return { automatic, snapshot, published };
}

test('build publishes a snapshot without scraping, refresh publishes once and readers ignore private changes', async () => {
  const stores = await fixture();
  const manual = [notice];
  await publishHistory({ manual, stores, build: true });
  assert.deepEqual(await readPublished(stores), manual);
  const collect = async () => [notice, item, item];
  assert.equal(await publishHistory({ manual, stores, collect }), 1);
  assert.deepEqual((await stores.automatic.read()).rows, [item]);
  assert.deepEqual(await readPublished(stores), [notice, item]);
  const previous = stores.published;
  stores.published = key => ({ ...previous(key), write: assert.fail });
  assert.equal(await publishHistory({ manual, stores, collect }), 0);
  await stores.automatic.write([]);
  assert.deepEqual(await readPublished(stores), [notice, item]);
});

test('Git changes survive broken storage and old merged versions cannot shadow a deployment', async () => {
  const stores = await fixture();
  await stores.automatic.write([item]);
  await publishHistory({ manual: [notice], stores, build: true });
  const correction = { ...item, resetAt: '2026-12-28T01:00:00Z' };
  const manual = [notice, correction];
  const oldKey = (await stores.snapshot.read()).rows.key;
  const previous = stores.published;
  stores.published = key => ({ ...previous(key), async write() { throw Error('offline'); } });
  await publishHistory({ manual, stores, build: true });
  assert.notEqual((await stores.snapshot.read()).rows.key, oldKey);
  assert.deepEqual(await readPublished(stores), manual);
  stores.published = previous;
  await assert.rejects(publishHistory({ manual, stores, collect: async () => { throw Error('fetch failed'); } }));
  const key = (await stores.snapshot.read()).rows.key;
  assert.deepEqual((await previous(key).read()).rows, manual);
  await previous(key).write({ invalid: true });
  assert.deepEqual(await readPublished(stores), manual);
});

test('invalid private data never overwrites good output, broken private storage still permits Git builds', async () => {
  const stores = await fixture();
  await stores.automatic.write([item]);
  await publishHistory({ manual: [notice], stores, build: true });
  await stores.automatic.write([{ ...item, sourceUrl: 'javascript:alert(1)' }]);
  await assert.rejects(publishHistory({ manual: [notice], stores, collect: async () => [] }));
  assert.deepEqual(await readPublished(stores), [notice, item]);
  const manual = [{ ...notice, text: 'Git correction' }];
  await publishHistory({ manual, stores, build: true });
  assert.deepEqual(await readPublished(stores), manual);
});

test('browser loads only the shared CDN route', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return Response.json([notice, item]);
  });
  assert.deepEqual(await upcoming.load(), [notice, item]);
  assert.deepEqual(calls, ['/reset-announcements.json']);
});

test('failed merged upload is retried without requiring another new post', async () => {
  const stores = await fixture();
  const manual = [notice];
  await publishHistory({ manual, stores, build: true });
  const previous = stores.published;
  stores.published = key => ({ ...previous(key), async write() { throw Error('offline'); } });
  await assert.rejects(publishHistory({ manual, stores, collect: async () => [item] }));
  assert.deepEqual(await readPublished(stores), manual);
  stores.published = previous;
  assert.equal(await publishHistory({ manual, stores, collect: async () => [] }), 0);
  assert.deepEqual(await readPublished(stores), [notice, item]);
});
