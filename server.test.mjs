import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import planner from './planner.js';
import upcomingResets from './public/reset-catalog.js';
import { createServer } from './server.mjs';

const minute = (date, offset = '+08:00') => Date.parse(date + offset) / 60_000;
const card = (at, number) => ({ until: at, field: `card-until-${number}` });
const example = {
  timeZone: 'Asia/Shanghai',
  snapshot: minute('2026-11-21T09:00'),
  mode: 'extreme',
  hours: [480, 1380],
  subscription: { end: minute('2026-11-30T17:00'), channel: 'ios', graceDays: 3,
    renew: true, renewDays: null, billingDay: null },
  long: { start: null, end: minute('2026-11-27T09:00'), remaining: 86 },
  short: { amount: 16, remaining: 100, end: null },
  card: { restart: true },
  cards: ['2026-11-21T13:00', '2026-11-23T09:00', '2026-12-21T09:00']
    .map((date, index) => card(minute(date), index + 1)),
  resets: [],
};

const server = createServer();
let url;
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(resolve => server.close(resolve)));

function post(data) {
  return fetch(url + '/api/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

async function receive(data) {
  const response = await post(data);
  const body = await response.text();
  assert.equal(response.status, 200, body);
  assert.match(response.headers.get('content-type'), /^application\/x-ndjson\b/);
  const messages = body.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(messages.at(-1).type, 'result', body);
  return messages;
}

async function solve(input) {
  return (await receive({ operation: 'plan', input })).at(-1).value;
}

test('serves the page and its assets, with the planner and server files outside the public routes', async () => {
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.doesNotMatch(await page.text(), /src="[^"]*planner\.js/);
  for (const path of ['/app.js', '/chart-scale.js', '/reset-catalog.js', '/style.css', '/i18n.js']) {
    assert.equal((await fetch(url + path)).status, 200);
  }
  for (const path of ['/planner.js', '/server.mjs', '/api/plan.mjs', '/.openai/hosting.json']) {
    assert.equal((await fetch(url + path)).status, 404);
  }
  assert.equal((await fetch(url + '/api/plan')).status, 405);
});

test('serves the canonical calculator, crawl directives, and reciprocal guide translations', async () => {
  const site = 'https://codex-resetwise.pages.dev';
  const guides = { en: '/codex-reset-cards', 'zh-Hans': '/zh/codex-reset-cards' };
  const robots = await fetch(url + '/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get('content-type'), /^text\/plain\b/);
  assert.ok((await robots.text()).includes(`Sitemap: ${site}/sitemap.xml`));

  const sitemap = await fetch(url + '/sitemap.xml');
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get('content-type'), /^application\/xml\b/);
  const entries = [...(await sitemap.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) => loc);
  assert.deepEqual(entries, ['/', ...Object.values(guides)].map(path => site + path));

  for (const path of ['/', '/index.html']) {
    const page = await fetch(url + path);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes(`<link rel="canonical" href="${site}/">`));
    assert.ok(html.includes(`href="${guides['zh-Hans']}.html"`));
    assert.match(html, /<h1\b[^>]*>Codex /);
  }
  for (const path of Object.values(guides)) {
    const page = await fetch(url + path + '.html');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html\b/);
    const html = await page.text();
    assert.ok(html.includes(`<link rel="canonical" href="${site + path}">`));
    for (const [language, translated] of Object.entries({ ...guides, 'x-default': guides.en })) {
      assert.ok(html.includes(`<link rel="alternate" hreflang="${language}" href="${site + translated}">`));
    }
    assert.ok(html.includes('href="/#settings"'));
  }
});

test('exposes the complete reset announcement history with source and precision', async () => {
  const response = await fetch(url + '/reset-announcements.json');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^application\/json\b/);
  const history = await response.json();
  for (const notice of history) {
    assert.match(notice.id, /^[\w.-]{1,100}$/);
    assert.equal(new URL(notice.sourceUrl).protocol, 'https:');
    assert.ok(notice.text.trim());
    for (const time of [notice.resetAt, notice.postedAt]) {
      assert.match(time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      assert.ok(Number.isFinite(Date.parse(time)));
    }
    assert.equal(Date.parse(notice.resetAt) % 60_000, 0);
    assert.ok(['approximate', 'exact'].includes(notice.precision));
    assert.ok(['scheduled', 'withdrawn'].includes(notice.status));
  }
  assert.ok(history.some(notice => notice.sourceUrl === 'https://x.com/thsottiaux/status/2127647342405054646'));
});

test('selects all upcoming resets known at the snapshot in time order', () => {
  const snapshot = minute('2026-12-02T08:00');
  const record = (id, resetAt, postedAt = snapshot - 1, status = 'scheduled') => ({
    id, status, resetAt: new Date(resetAt * 60_000).toISOString(),
    postedAt: new Date(postedAt * 60_000).toISOString(),
  });
  const catalog = [record('late', snapshot + 4), record('withdrawn', snapshot, snapshot - 1, 'withdrawn'),
    record('now', snapshot), record('old', snapshot - 10), record('unpublished', snapshot + 2, snapshot + 1),
    record('later', snapshot + 3), record('next', snapshot + 2), record('also-next', snapshot + 2),
    record('late', snapshot + 1, snapshot + 1), record('later', snapshot + 3, snapshot + 1, 'withdrawn')];
  assert.deepEqual(upcomingResets(catalog, snapshot), [
    { at: snapshot, announcementId: 'now' }, { at: snapshot + 2, announcementId: 'next' },
    { at: snapshot + 3, announcementId: 'later' }, { at: snapshot + 4, announcementId: 'late' },
  ]);
  assert.deepEqual(upcomingResets(catalog, snapshot + 1), [
    { at: snapshot + 1, announcementId: 'late' }, { at: snapshot + 2, announcementId: 'unpublished' },
  ]);
});

test('merges eligible defaults once, respects explicit lists and keeps manual edits', async () => {
  const snapshot = minute('2026-12-01T18:42');
  const notice = { at: minute('2026-12-02T08:00'), announcementId: '2127647342405054646' };
  const input = { ...example, snapshot, cards: [], short: null,
    long: { end: snapshot + 10080, remaining: 0 },
    subscription: { ...example.subscription, end: notice.at + 480, renew: false, graceDays: 0 } };
  const legacy = await solve(input);
  const explicit = await solve({ ...input, resetMode: 'explicit' });
  assert.deepEqual(legacy.effectiveResets, [notice]);
  assert.deepEqual(legacy.events.filter(e => e.type === 'announced'), [
    { at: notice.at, type: 'announced', scope: 1, before: { used: 0, weeklyRemaining: 0 } },
  ]);
  assert.deepEqual(explicit.effectiveResets, []);
  assert.ok(legacy.total > explicit.total);
  const edited = { ...notice, at: notice.at + 10 };
  const oldClient = await solve({ ...input, resets: [{ at: edited.at }] });
  assert.deepEqual(oldClient.effectiveResets, [{ at: edited.at }]);
  const override = await solve({ ...input, resetMode: 'auto', resets: [edited] });
  assert.deepEqual(override.effectiveResets, [edited]);
  const manual = [1, 2, 3].map(i => ({ at: snapshot + i }));
  const full = await solve({ ...input, resetMode: 'auto', resets: [...manual, manual[0]] });
  assert.deepEqual(full.effectiveResets, manual);
  const duplicate = await solve({ ...input, resetMode: 'auto', resets: [notice, { at: notice.at }] });
  assert.deepEqual(duplicate.effectiveResets, [notice]);
  const sameMinute = await solve({ ...input, resetMode: 'auto', resets: [{ at: notice.at }] });
  assert.equal(sameMinute.events.filter(e => e.type === 'announced').length, 1);
  for (const outside of [minute('2026-12-01T14:12'), notice.at + 1]) {
    assert.deepEqual((await solve({ ...input, snapshot: outside })).effectiveResets, []);
  }
  assert.equal((await post({ operation: 'plan', input: { ...input, resetMode: 'other' } })).status, 400);
});

test('plans the three-card example and keeps its 916% total when the third card moves past renewal', async () => {
  const original = await solve(example);
  const rejoin = minute('2026-12-03T17:00');
  assert.equal(original.baseline, 686);
  assert.deepEqual(original.renewal, { kind: 'restart', at: rejoin });

  async function moveLater(plan, checkFirst = false) {
    const jobs = [{ action: 3, direction: 1 }];
    if (checkFirst) jobs.push({ action: 1, direction: -1 });
    const updates = await receive({ operation: 'choices', plan: plan.planToken, jobs });
    if (checkFirst) assert.equal(updates.find(item => item.value?.action === 1).value.choice, null);
    const candidate = updates.find(item => item.value?.action === 3).value.choice;
    assert.equal(typeof candidate, 'string');
    return (await receive({ operation: 'describe', plan: plan.planToken, candidate })).at(-1).value;
  }

  const before = await moveLater(original, true);
  assert.ok(before.cards[2].window.end < rejoin);
  const after = await moveLater(before);
  assert.deepEqual(after.cards[2].window, {
    start: minute('2026-12-04T23:01'), end: minute('2026-12-05T10:59'),
  });
  for (const result of [original, before, after]) {
    assert.equal(result.total, 916);
    assert.deepEqual(result.cards.map(({ gain }) => gain), [30, 100, 100]);
    assert.deepEqual(result.cards.map(({ number }) => number), [1, 2, 3]);
  }
});

test('moves a signed card directly to a later equal-quota window', async () => {
  const original = await solve(example);
  const target = minute('2026-12-05T08:00');
  const drop = { operation: 'move', plan: original.planToken, action: 3, at: target };
  const plan = (await receive(drop)).at(-1).value;
  assert.equal(plan.cards[2].at, target);
  assert.equal(plan.total, original.total);
  assert.deepEqual(plan.renewal, original.renewal);
  assert.deepEqual(plan.cards.slice(0, 2), original.cards.slice(0, 2));
  const again = await receive({ ...drop, plan: plan.planToken });
  assert.equal(again.at(-1).value, null);
  for (const invalid of [{ action: 'renewal' }, { action: 4 }, { at: target + 0.5 }, { plan: 'invalid' }]) {
    assert.equal((await post({ ...drop, ...invalid })).status, 400);
  }
});

test('returns all card windows and applies a time that needs coordinated card moves', async () => {
  const start = example.snapshot;
  const input = { ...example, short: null, long: { remaining: 0, end: start + 10080 },
    subscription: { ...example.subscription, end: start + 40, renew: false, graceDays: 0 },
    cards: [card(start + 20, 1), card(start + 30, 2)] };
  const original = await solve(input);
  const query = { operation: 'windows', plan: original.planToken, action: 2 };
  assert.deepEqual((await receive(query)).at(-1).value, [{ start: start + 1, end: start + 29 }]);
  const moved = (await receive({ ...query, operation: 'move', at: start + 1 })).at(-1).value;
  assert.deepEqual(moved.cards.map(card => card.at), [start, start + 1]);
  assert.equal(moved.total, original.total);
  assert.equal((await post({ ...query, action: 3 })).status, 400);
});

test('moves a card past a fixed downgrade with a recalculated signed quota, then moves it back', async () => {
  const tierAt = minute('2026-12-04T23:59');
  const target = minute('2026-12-05T12:00');
  const input = {
    ...example, snapshot: minute('2026-12-01T18:42'), short: null,
    subscription: { ...example.subscription, end: minute('2026-12-01T23:59') },
    tierChange: { from: 'pro100', to: 'plus', at: tierAt, weeklyPercent: 10 },
    long: { end: minute('2026-12-08T09:46'), remaining: 96 },
    cards: ['2026-12-02T06:35', '2026-12-13T06:30', '2026-12-26T14:03'].map((date, i) => card(minute(date), i + 1)),
    resetMode: 'explicit',
    resets: [{ at: minute('2026-12-02T08:00'), announcementId: '2127647342405054646' }],
  };
  const original = await solve(input);
  const query = { plan: original.planToken, action: 3, operation: 'windows' };
  const strictlyEqual = (await receive(query)).at(-1).value;
  assert.ok(strictlyEqual.length > 0);
  assert.ok(strictlyEqual.every(range => range.end < tierAt));
  assert.equal((await post({ ...query, allowQuotaChange: 'false' })).status, 400);
  const physical = (await receive({ ...query, allowQuotaChange: true })).at(-1).value;
  assert.ok(physical.some(range => range.start <= target && target <= range.end));
  const drop = { ...query, operation: 'move', at: target };
  assert.equal((await receive(drop)).at(-1).value, null);
  const moved = (await receive({ ...drop, allowQuotaChange: true })).at(-1).value;
  assert.deepEqual(moved.effectiveResets, input.resets);
  assert.equal(moved.cards[2].at, target);
  assert.ok(Math.abs(original.total - 536) < 1e-6);
  assert.ok(Math.abs(moved.total - 446) < 1e-6);
  assert.equal(moved.baseline, original.baseline);
  assert.deepEqual(moved.renewal, original.renewal);
  const [choice] = await receive({ operation: 'choices', plan: moved.planToken, jobs: [{ action: 3, direction: 1 }] });
  assert.equal(typeof choice.value.choice, 'string');
  const later = (await receive({ operation: 'describe', plan: moved.planToken, candidate: choice.value.choice })).at(-1).value;
  assert.deepEqual(later.effectiveResets, input.resets);
  assert.ok(later.cards[2].at > target);
  assert.ok(Math.abs(later.total - moved.total) < 1e-6);
  const back = (await receive({ ...drop, plan: moved.planToken, at: original.cards[2].at,
    allowQuotaChange: true })).at(-1).value;
  assert.equal(back.cards[2].at, original.cards[2].at);
  assert.ok(Math.abs(back.total - original.total) < 1e-6);
});

test('only an opted-in drag can lower quota after resubscribing', async () => {
  const original = await solve(example);
  const protectedTime = minute('2026-12-05T08:00');
  const lowerTime = minute('2026-12-04T08:00');
  assert.ok(original.renewal.at < lowerTime && lowerTime < protectedTime);
  const query = { operation: 'windows', plan: original.planToken, action: 3 };
  const contains = (windows, at) => windows.some(range => range.start <= at && at <= range.end);
  const protectedWindows = (await receive(query)).at(-1).value;
  assert.ok(contains(protectedWindows, protectedTime));
  assert.ok(!contains(protectedWindows, lowerTime));
  const allWindows = (await receive({ ...query, allowQuotaChange: true })).at(-1).value;
  assert.ok(contains(allWindows, protectedTime) && contains(allWindows, lowerTime));
  const move = { ...query, operation: 'move', at: lowerTime };
  assert.equal((await receive({ ...move, allowQuotaChange: false })).at(-1).value, null);
  const lower = (await receive({ ...move, allowQuotaChange: true })).at(-1).value;
  assert.equal(lower.total, 864);
  assert.equal(lower.cards[2].at, lowerTime);
  assert.equal(original.total, 916);
  const locked = (await receive({ ...query, plan: lower.planToken, allowQuotaChange: false })).at(-1).value;
  assert.ok(contains(locked, lowerTime));
});

test('rejects non-boolean drag options', async () => {
  const { planToken } = await solve(example);
  for (const operation of ['windows', 'move']) {
    const query = { operation, plan: planToken, action: 3, at: example.snapshot + 2 };
    for (const allowQuotaChange of ['true', null, 1]) {
      assert.equal((await post({ ...query, allowQuotaChange })).status, 400);
    }
  }
});

test('keeps each concurrent request in its own time zone through DST and monthly renewal', async () => {
  const start = minute('2026-11-01T00:00', '-07:00');
  const sensitive = {
    ...example, snapshot: start, mode: 'healthy', hours: [90, 120], short: null,
    subscription: { ...example.subscription, channel: 'web', end: minute('2026-11-30T16:30', '-08:00') },
    long: { start: null, end: start + 10_080, remaining: 10 },
    cards: [card(start, 1)],
  };
  function expected(input) {
    const previous = process.env.TZ;
    process.env.TZ = input.timeZone;
    try {
      const search = planner.planReset({ ...input, timeZone: undefined });
      let step;
      do { step = search.next(); } while (!step.done);
      return step.value;
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  }

  const inputs = ['America/Los_Angeles', 'Asia/Shanghai', 'America/Los_Angeles', 'UTC']
    .map(timeZone => ({ ...sensitive, timeZone }));
  const expectedPlans = inputs.map(expected);
  assert.notDeepEqual(expectedPlans[0].usageWindows, expectedPlans[1].usageWindows);
  assert.notEqual(expectedPlans[0].end, expectedPlans[1].end);
  const previous = process.env.TZ;
  const actual = await Promise.all(inputs.map(solve));
  assert.deepEqual(actual.map(({ planToken, effectiveResets, ...result }) => result), expectedPlans);
  assert.equal(process.env.TZ, previous);
});

test('streams a preliminary plan before confirming the best result', async () => {
  const day = 1440;
  const input = {
    ...example,
    subscription: { ...example.subscription, renewDays: 30 },
    long: { ...example.long, end: example.snapshot + 4 * day, remaining: 24 },
    cards: [1, 2, 3].map(number => card(example.snapshot + 30 * day, number)),
  };
  const messages = await receive({ operation: 'plan', input });
  const draft = messages.find(message => message.type === 'progress');
  assert.ok(draft);
  assert.ok(draft.value.total <= 924);
  assert.equal(messages.at(-1).value.total, 924);
});

test('rejects invalid time zones, expired references and unknown operations', async () => {
  const invalid = await post({ operation: 'plan', input: { ...example, timeZone: 'Not/AZone' } });
  assert.equal(invalid.status, 400);
  const plan = await solve(example);
  const invalidPlan = await post({ operation: 'choices', plan: `A${plan.planToken}`, jobs: [] });
  assert.equal(invalidPlan.status, 400);
  assert.equal((await post({ operation: 'unknown' })).status, 400);
});

test('bounds card and announcement counts before running the planner', async () => {
  const input = { ...example, subscription: { ...example.subscription, end: example.snapshot, graceDays: 0, renew: false },
    cards: Array.from({ length: 16 }, (_, index) => card(example.snapshot + 1, index + 1)),
    resets: Array.from({ length: 3 }, (_, index) => ({ at: example.snapshot + index + 1 })) };
  assert.equal((await solve(input)).total, 0);

  const tooManyCards = { ...input, cards: [...input.cards, card(example.snapshot + 1, 17)] };
  const tooManyResets = { ...input, resets: [...input.resets, { at: example.snapshot + 4 }] };
  for (const [oversized, field, message] of [
    [tooManyCards, 'add-card', '最多可安排 16 张重置卡。'],
    [tooManyResets, 'add-reset', '最多可添加 3 条自动重置公告。'],
  ]) {
    const response = await post({ operation: 'plan', input: oversized });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { field, message });
  }
});

test('reports an exhausted search budget without returning a final plan', async t => {
  let time = 100;
  t.mock.method(performance, 'now', () => time);
  t.mock.method(planner, 'planReset', function* () {
    time += 5000;
    yield;
    assert.fail('Search should stop at the budget');
  });

  const response = await post({ operation: 'plan', input: example });
  const frames = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(response.status, 200);
  assert.deepEqual(frames.map(frame => frame.type), ['error']);
  assert.match(frames[0].value.message, /计算超时/);
});

test('validates the continuous-only option and keeps it when searching signed alternatives', async () => {
  const paidEnd = example.snapshot + 60;
  const input = { ...example, cards: [], short: null, long: { end: paidEnd + 1, remaining: 100 },
    subscription: { end: paidEnd, channel: 'web', graceDays: 0, renew: true, renewDays: 1, allowLapse: false } };
  const plan = await solve(input);
  assert.equal(plan.renewal.kind, 'continue');
  const job = { action: 'renewal', direction: 1 };
  const [update] = await receive({ operation: 'choices', plan: plan.planToken, jobs: [job] });
  assert.deepEqual(update.value, { ...job, choice: null });

  input.subscription.allowLapse = 'false';
  const response = await post({ operation: 'plan', input });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).field, 'renew-continuous-only');
});

test('rejects invalid tier changes before running the planner', async () => {
  const { snapshot, subscription } = example;
  const tierChange = { from: 'pro100', to: 'plus', at: subscription.end, weeklyPercent: 10 };
  const input = { ...example, tierChange };
  const cases = [
    [{ ...input, tierChange: 'plus' }, 'tier-from'],
    [{ ...input, tierChange: { ...tierChange, from: 'constructor' } }, 'tier-from'],
    [{ ...input, tierChange: { ...tierChange, to: 'pro100' } }, 'tier-to'],
    [{ ...input, tierChange: { ...tierChange, at: snapshot - 1 } }, 'tier-at'],
    [{ ...input, tierChange: { ...tierChange, at: subscription.end + 3 * 1440 + 1 } }, 'tier-at'],
    [{ ...input, subscription: { ...subscription, end: snapshot, graceDays: 0 },
      tierChange: { ...tierChange, at: snapshot } }, 'tier-at'],
    [{ ...input, subscription: { ...subscription, renew: false } }, 'subscription-renew'],
    [{ ...input, tierChange: { ...tierChange, weeklyPercent: undefined } }, 'tier-weekly-percent'],
    [{ ...input, tierChange: { ...tierChange, weeklyPercent: 0 } }, 'tier-weekly-percent'],
    [{ ...input, tierChange: { ...tierChange, weeklyPercent: 10001 } }, 'tier-weekly-percent'],
    [{ ...input, tierChange: { ...tierChange, shortAmount: 0 } }, 'tier-short-amount'],
    [{ ...input, tierChange: { ...tierChange, shortAmount: 101 } }, 'tier-short-amount'],
    [{ ...input, tierChange: { ...tierChange, to: 'pro200', shortAmount: 16 } }, 'tier-short-amount'],
  ];
  for (const [invalidInput, field] of cases) {
    const response = await post({ operation: 'plan', input: invalidInput });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).field, field);
  }
});

test('keeps the tier change and current quota units when describing a signed alternative', async () => {
  const at = example.snapshot + 60;
  const input = { ...example, short: null, long: { end: at + 300, remaining: 80 },
    subscription: { end: at, channel: 'web', graceDays: 0, renew: true, renewDays: 1 },
    tierChange: { from: 'pro100', to: 'pro200', at, weeklyPercent: 200 },
    card: { restart: false }, cards: [card(at + 1440, 1)] };
  const original = await solve(input);
  const jobs = [{ action: 1, direction: -1 }, { action: 1, direction: 1 }, { action: 'renewal', direction: 1 }];
  const messages = await receive({ operation: 'choices', plan: original.planToken, jobs });
  const choices = messages.filter(message => message.type === 'progress').map(message => message.value);
  assert.equal(choices.find(choice => choice.action === 'renewal').choice, null);
  const candidate = choices.find(choice => choice.action === 1 && typeof choice.choice === 'string')?.choice;
  assert.ok(candidate);
  const alternative = (await receive({ operation: 'describe', plan: original.planToken, candidate })).at(-1).value;

  assert.notEqual(alternative.cards[0].at, original.cards[0].at);
  for (const plan of [original, alternative]) {
    const { kind, from, to, at: effective } = plan.renewal;
    assert.deepEqual({ kind, from, to, at: effective }, { kind: 'switch', from: 'pro100', to: 'pro200', at });
    assert.equal(plan.end, at + 1440);
    assert.equal(plan.baseline, 380);
    assert.equal(plan.total, 580);
  }
});

test('applies the supplied Plus 5-hour allowance at a switch at the snapshot', async () => {
  const { snapshot } = example;
  const input = { ...example, short: null, long: { end: snapshot + 4 * 1440, remaining: 100 },
    subscription: { end: snapshot + 60, channel: 'web', graceDays: 0, renew: true, renewDays: 1 },
    tierChange: { from: 'pro100', to: 'plus', at: snapshot, weeklyPercent: 10, shortAmount: 25 }, cards: [] };
  const plan = await solve(input);
  assert.equal(plan.total, 10);
  assert.equal(plan.usageWindows[0].amount, 2.5);
});

test('measures both tiers against the current allowance when upgrading from Plus', async () => {
  const at = example.snapshot + 60;
  const input = { ...example, long: { end: at + 4 * 1440, remaining: 80 },
    subscription: { end: at, channel: 'web', graceDays: 0, renew: true, renewDays: 1 },
    tierChange: { from: 'plus', to: 'pro100', at, weeklyPercent: 1000 }, cards: [] };
  const plan = await solve(input);
  assert.equal(plan.baseline, 980);
  assert.equal(plan.total, 980);
  assert.deepEqual(plan.usageWindows.map(({ amount }) => amount), [16, 964]);
});

test('reports a failed direction, keeps confirmed results, and allows a retry', async t => {
  const original = await solve(example);
  const alternate = planner.alternatePlan;
  let fail = true;
  t.mock.method(console, 'error', () => {});
  t.mock.method(planner, 'alternatePlan', function* (input, result, action, direction, options) {
    if (fail && action === 3 && direction === 1) throw new Error('Simulated search failure');
    return yield* alternate(input, result, action, direction, options);
  });

  const later = { action: 3, direction: 1 };
  const earlier = { action: 1, direction: -1 };
  const search = jobs => receive({ operation: 'choices', plan: original.planToken, jobs });
  const failed = await search([later, earlier]);
  const failure = failed.find(frame => frame.value?.action === 3).value;
  assert.equal(failure.direction, 1);
  assert.equal('choice' in failure, false);
  assert.match(failure.error.message, /请重试/);
  assert.deepEqual(failed.find(frame => frame.value?.action === 1).value, { ...earlier, choice: null });

  fail = false;
  const retried = await search([later]);
  assert.equal(typeof retried[0].value.choice, 'string');
});

test('serves the same merged history on both routes without a public refresh endpoint', async () => {
  const history = await fetch(url + '/reset-announcements.json');
  const api = await fetch(url + '/api/announcements');
  assert.deepEqual(await history.json(), await api.json());
  assert.equal(history.headers.get('cache-control'), 'public, max-age=0, s-maxage=900');
  const variant = await fetch(url + '/reset-announcements.json?extra=1', { redirect: 'manual' });
  assert.equal(variant.status, 308);
  assert.equal(variant.headers.get('location'), '/reset-announcements.json');
  assert.equal((await fetch(url + '/reset-announcements.json', { method: 'POST' })).status, 405);
  assert.equal((await fetch(url + '/api/refresh-announcements')).status, 404);
  assert.equal((await fetch(url + '/api/refresh-announcements', { method: 'POST' })).status, 404);
});

test('auto plans use the CDN catalog, fall back to the snapshot and skip fetching for explicit lists', async t => {
  const original = globalThis.fetch;
  const calls = [];
  const notice = { id: 'cdn', postedAt: '2026-12-01T06:13:50Z', resetAt: '2026-12-02T00:00:00Z',
    sourceUrl: 'https://x.com/thsottiaux/status/2127647342405054646', status: 'scheduled' };
  let respond = () => Response.json([notice]);
  t.mock.method(globalThis, 'fetch', (path, options) => {
    if (path === url + '/api/plan') return original(path, options);
    calls.push(String(path));
    return respond();
  });
  const snapshot = minute('2026-12-01T18:42');
  const input = { ...example, snapshot, cards: [], short: null, resetMode: 'auto',
    long: { end: snapshot + 10080, remaining: 0 },
    subscription: { ...example.subscription, end: snapshot + 1440, renew: false, graceDays: 0 } };
  assert.equal((await solve(input)).effectiveResets[0].announcementId, 'cdn');
  assert.deepEqual((await solve({ ...input, resetMode: 'explicit' })).effectiveResets, []);
  assert.deepEqual(calls, [url + '/reset-announcements.json']);
  for (respond of [() => Response.json([]), () => Response.json({}), () => new Response(null, { status: 503 }), () => { throw Error('offline'); }]) {
    assert.equal((await solve(input)).effectiveResets[0].announcementId, '2127647342405054646');
  }
  assert.equal(calls.length, 5);
});
