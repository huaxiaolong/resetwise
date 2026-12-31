import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker, { refresh } from './worker.mjs';
import manual from './data/reset-announcements.json' with { type: 'json' };

const notice = {
  id: '2136995950824673699', sourceUrl: 'https://x.com/thsottiaux/status/2136995950824673699',
  postedAt: '2027-01-01T00:00:00Z', resetAt: '2027-01-01T02:00:00Z',
  text: 'Reset at 6pm PST today.', precision: 'exact', status: 'scheduled',
};

test('scheduled collection persists new notices once and shares them with the planner', async () => {
  const data = new Map();
  let writes = 0;
  const kv = {
    get: key => JSON.parse(data.get(key) ?? 'null'),
    put(key, value) { writes++; data.set(key, value); },
  };
  const env = { ANNOUNCEMENTS: kv, RESETWISE_PLAN_SECRET: 'test' };
  assert.equal(await refresh(kv, () => [notice]), 1);
  assert.equal(await refresh(kv, () => [notice]), 0);
  assert.equal(writes, 1);
  const response = await worker.fetch(new Request('https://example.org/reset-announcements.json'), env);
  assert.deepEqual((await response.json()).at(-1), notice);
  const snapshot = Date.parse(notice.postedAt) / 60000;
  const input = {
    timeZone: 'Asia/Shanghai', snapshot, mode: 'extreme',
    subscription: { end: snapshot + 300, channel: 'web', graceDays: 0, renew: false },
    long: { end: snapshot + 300, remaining: 50 }, card: { restart: true }, cards: [], resets: [],
  };
  const plan = await worker.fetch(new Request('https://example.org/api/plan', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'plan', input }),
  }), env);
  const result = JSON.parse((await plan.text()).trim().split('\n').at(-1));
  assert.deepEqual(result.value.effectiveResets, [{ announcementId: notice.id, at: snapshot + 120 }]);
});

test('invalid KV data falls back to Git and prevents scheduled overwrites', async () => {
  const kv = { get: () => [{}], put: () => assert.fail('unexpected write') };
  await assert.rejects(refresh(kv, () => [notice]), /Invalid automatic/);
  const response = await worker.fetch(new Request('https://example.org/api/announcements'), { ANNOUNCEMENTS: kv });
  assert.deepEqual(await response.json(), manual);
});

test('old Worker links redirect to Pages while API paths stay on the Worker', async () => {
  for (const path of ['/', '/index.html', '/zh/codex-reset-cards.html']) {
    const response = await worker.fetch(new Request('https://example.org' + path + '?plan=123'), {});
    assert.equal(response.status, 307);
    assert.equal(response.headers.get('Location'), 'https://codex-resetwise.pages.dev' + path + '?plan=123');
  }
  for (const path of ['/app.js', '/api/unknown', '/worker.mjs']) {
    assert.equal((await worker.fetch(new Request('https://example.org' + path), {})).status, 404);
  }
});
