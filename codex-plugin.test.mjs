import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createServer } from './server.mjs';
import { buildInput, first, more, normalizeUsage } from './codex-plugin/skills/plan-codex-quota/scripts/resetwise.mjs';

const ms = value => Date.parse(value + '+08:00');
const minute = value => ms(value) / 60_000;
const publicOrigin = 'https://codex-resetwise.vercel.app';
const snapshot = '2026-11-21T09:00';
const weekly = { windowDurationMins: 10_080, usedPercent: 14, resetsAt: ms('2026-11-27T09:00') / 1000 };
const short = { windowDurationMins: 300, usedPercent: 0, resetsAt: null };
const subscription = { end: minute('2026-11-30T17:00'), channel: 'ios' };
const credits = ['2026-11-21T13:00', '2026-11-23T09:00', '2026-12-21T09:00']
  .map((expiry, index) => ({ id: `example-card-${index}`, status: 'available', resetType: 'codexRateLimits', expiresAt: ms(expiry) / 1000 }));

function usage(planType, secondary, resetCredits = { availableCount: credits.length, credits }) {
  return normalizeUsage({
    rateLimitsByLimitId: { codex: { planType, primary: weekly, secondary }, other: { primary: short } },
    rateLimitResetCredits: resetCredits,
  }, ms(snapshot), 'Asia/Shanghai');
}

const server = createServer();
let origin;
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(resolve => server.close(resolve)));

test('keeps current Pro tiers weekly-only and checks actual window lengths before using the plan tier', () => {
  for (const tier of ['prolite', 'pro', 'promax']) {
    const profile = usage(tier, null);
    assert.equal(profile.fiveHour.status, 'weekly-only');
    assert.equal(buildInput(profile, { subscription }).input.short, null);
  }
  const withWindow = usage('prolite', short);
  assert.deepEqual(withWindow.fiveHour, { status: 'limited', remaining: 100, end: null });
  assert.deepEqual(buildInput(withWindow, { subscription }).input.short, { amount: 16, remaining: 100, end: null });
  assert.deepEqual(buildInput(usage('plus', null), { subscription }), { missing: ['short'] });
});

test('keeps missing card details and subscription fields visible to the caller', async () => {
  const entries = [credits[0], { ...credits[1], expiresAt: null }, { ...credits[2], status: 'redeemed' }];
  const profile = usage('prolite', null, { availableCount: 3, credits: entries });
  assert.deepEqual(profile.cards, [minute('2026-11-21T13:00')]);
  assert.equal(profile.missingCardExpiries, 2);
  assert.deepEqual(await first({ usage: profile }, origin), { missing: ['subscription.end', 'cards'] });
});

test('uses the current account tier and requires a target, effective time, and weekly quota ratio for a switch', () => {
  const at = subscription.end;
  const profiles = [
    ['plus', short, 'plus', 'pro100'],
    ['prolite', null, 'pro100', 'plus'],
    ['pro', null, 'pro200', 'plus'],
    ['promax', null, 'pro500', 'plus'],
  ];
  for (const [planType, secondary, from, to] of profiles) {
    const { input } = buildInput(usage(planType, secondary), {
      subscription: { ...subscription, renew: false }, tierChange: { to, at, weeklyPercent: 10 },
    });
    assert.deepEqual(input.tierChange, { from, to, at, weeklyPercent: 10 });
    assert.equal(input.subscription.renew, true);
  }

  const unknown = usage('unknown', short);
  assert.deepEqual(buildInput(unknown, { subscription, tierChange: {} }), {
    missing: ['tierChange.from', 'tierChange.to', 'tierChange.at', 'tierChange.weeklyPercent'],
  });
  const knownChange = { from: 'pro100', to: 'plus', at, weeklyPercent: 10, shortAmount: 20 };
  assert.deepEqual(buildInput(unknown, { subscription, tierChange: knownChange }).input.tierChange, knownChange);
});

test('defaults iOS grace to three days and respects explicit values only for iOS', () => {
  const profile = usage('prolite', null);
  assert.equal(buildInput(profile, { subscription }).input.subscription.graceDays, 3);
  for (const graceDays of [0, 1.5, 7]) {
    const ios = buildInput(profile, { subscription: { ...subscription, graceDays } }).input.subscription;
    assert.equal(ios.channel, 'ios');
    assert.equal(ios.graceDays, graceDays);
  }
  for (const channel of [undefined, 'web']) {
    const web = buildInput(profile, { subscription: { ...subscription, channel, graceDays: 3 } }).input.subscription;
    assert.equal(web.channel, 'web');
    assert.equal(web.graceDays, 0);
  }
});

test('requests current weekly usage up to the end of iOS grace', () => {
  const end = subscription.end + 3 * 1440;
  const profile = { ...usage('prolite', null), weekly: null };
  assert.deepEqual(buildInput({ ...profile, snapshot: end - 1 }, { subscription }), { missing: ['weekly'] });
  assert.ok(buildInput({ ...profile, snapshot: end }, { subscription }).input);
});

test('distinguishes automatic announcements from a user-supplied reset list', () => {
  const profile = usage('prolite', null);
  const at = profile.snapshot + 60;
  assert.equal(buildInput(profile, { subscription }).input.resetMode, 'auto');
  for (const resets of [[], [at]]) {
    const input = buildInput(profile, { subscription, resets }).input;
    assert.equal(input.resetMode, 'explicit');
    assert.deepEqual(input.resets, resets.map(at => ({ at })));
  }
  const merged = buildInput(profile, { subscription, resets: [at], resetMode: 'auto' }).input;
  assert.equal(merged.resetMode, 'auto');
  assert.deepEqual(merged.resets, [{ at }]);
});

test('pins the effective announcements in a prefill and its follow-up after a reschedule', async t => {
  const params = { usage: usage('plus', short), settings: { subscription } };
  const at = params.usage.snapshot + 240;
  const announced = { at, announcementId: 'announcement-1' };
  let catalogAt = at;
  const liveFetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const request = JSON.parse(options.body);
    if (request.operation === 'plan' && request.input.resetMode === 'auto') {
      request.input.resets = [{ ...announced, at: catalogAt }];
      request.input.resetMode = 'explicit';
    }
    return liveFetch(url, { ...options, body: JSON.stringify(request) });
  });
  const original = await first(params, origin);
  const pinned = JSON.parse(Buffer.from(new URLSearchParams(new URL(original.url).hash.slice(1)).get('prefill'), 'base64url'));
  assert.equal(pinned.resetMode, 'explicit');
  assert.deepEqual(pinned.resets, [announced]);
  assert.deepEqual(original.context.input, pinned);
  assert.equal(original.announcedResets[0].applied, true);
  assert.equal(original.announcementHistoryUrl, publicOrigin + '/reset-announcements.json');

  catalogAt += 60;
  const revised = await first(params, origin);
  assert.equal(revised.context.input.resets[0].at, catalogAt);
  const replay = await fetch(origin + '/api/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'plan', input: pinned }) });
  const replayedPlan = JSON.parse((await replay.text()).trim().split('\n').at(-1)).value;
  assert.deepEqual(replayedPlan.effectiveResets, [announced]);
  assert.equal(replayedPlan.total, original.total);
  const alternate = await more({ context: original.context, action: 3, direction: 1 });
  assert.equal(alternate.context.origin, origin);
  assert.equal(new URL(alternate.url).origin, publicOrigin);
  assert.equal(alternate.url, original.url);
  assert.deepEqual(alternate.context.input, pinned);
  assert.deepEqual(alternate.announcedResets, original.announcedResets);
  const cleared = await first({ ...params, settings: { subscription, resets: [] } }, origin);
  assert.deepEqual(cleared.announcedResets, []);
  assert.deepEqual(cleared.context.input.resets, []);
});

test('pins the input resets used by an older service without catalog support', async t => {
  const profile = usage('prolite', null);
  const at = profile.snapshot + 60;
  t.mock.method(globalThis, 'fetch', () => new Response(JSON.stringify({ type: 'result', value: {
    cards: [], end: subscription.end, events: [{ at, type: 'announced' }],
  } })));
  const plan = await first({ usage: profile, settings: { subscription, resets: [at], resetMode: 'auto' } }, origin);
  assert.deepEqual(plan.context.input.resets, [{ at }]);
  assert.equal(plan.context.input.resetMode, 'explicit');
  assert.equal(plan.announcedResets[0].applied, true);
  assert.equal(plan.announcementHistoryUrl, undefined);
});

test('keeps prefill links public when planning against a local service', async t => {
  const savedOrigin = process.env.RESETWISE_BASE_URL;
  t.after(() => {
    if (savedOrigin === undefined) delete process.env.RESETWISE_BASE_URL;
    else process.env.RESETWISE_BASE_URL = savedOrigin;
  });
  delete process.env.RESETWISE_BASE_URL;

  const liveFetch = globalThis.fetch;
  const request = t.mock.method(globalThis, 'fetch', (url, options) =>
    liveFetch(new URL(new URL(url).pathname, origin), options));
  const input = { usage: usage('prolite', null), settings: { subscription } };

  const hosted = await first(input);
  assert.equal(request.mock.calls[0].arguments[0], publicOrigin + '/api/plan');
  assert.equal(new URL(hosted.url).origin, publicOrigin);

  process.env.RESETWISE_BASE_URL = origin;
  const local = await first(input);
  const posts = request.mock.calls.filter(call => call.arguments[1]?.method === 'POST');
  assert.equal(posts[1].arguments[0], origin + '/api/plan');
  assert.equal(local.context.origin, origin);
  assert.equal(local.url, hosted.url);
});

test('passes a continuous annual renewal through the Skill and its prefill link', async () => {
  const profile = usage('prolite', null, { availableCount: 0, credits: [] });
  const term = { end: profile.snapshot + 365 * 1440, renewDays: 366, allowLapse: false };
  const plan = await first({ usage: profile, settings: { subscription: term } }, origin);
  assert.equal(plan.steps[0].renewal, 'continue');
  const encoded = new URLSearchParams(new URL(plan.url).hash.slice(1)).get('prefill');
  const prefill = JSON.parse(Buffer.from(encoded, 'base64url').toString());
  assert.equal(prefill.subscription.allowLapse, false);
  assert.equal(prefill.subscription.renewDays, 366);
  assert.equal(prefill.tierChange, undefined);
  assert.deepEqual(await more({ context: plan.context, action: 'renewal' }), { exhausted: true });
});

test('prefills a fixed tier switch and labels quota in units of the starting tier', async () => {
  const profile = usage('pro', null, { availableCount: 0, credits: [] });
  const tierChange = { to: 'plus', at: subscription.end, weeklyPercent: 5, shortAmount: 20 };
  const plan = await first({ usage: profile, settings: { subscription, tierChange } }, origin);
  assert.equal(plan.quotaBasis, 'pro200');
  assert.deepEqual(plan.steps, [{ kind: 'tier-change', at: subscription.end, window: '11/30 17:00', from: 'pro200', to: 'plus' }]);
  const encoded = new URLSearchParams(new URL(plan.url).hash.slice(1)).get('prefill');
  const prefill = JSON.parse(Buffer.from(encoded, 'base64url').toString());
  assert.deepEqual(prefill.tierChange, { from: 'pro200', ...tierChange });
  assert.equal(prefill.subscription.renew, true);
  assert.deepEqual(plan.context.actions, []);
  assert.deepEqual(await more({ context: plan.context }), { exhausted: true });
});

test('does not present a same-tier plan when an older service ignores a tier switch', async t => {
  const profile = usage('prolite', null, { availableCount: 0, credits: [] });
  const tierChange = { to: 'plus', at: subscription.end, weeklyPercent: 10 };
  t.mock.method(globalThis, 'fetch', () => new Response(JSON.stringify({
    type: 'result', value: { cards: [], renewal: { kind: 'continue' } },
  })));
  await assert.rejects(first({ usage: profile, settings: { subscription, tierChange } }, origin),
    /did not apply the tier change/);
});

test('makes an explicit zero-grace plan and finds a later window with the same quota', async () => {
  const original = await first({ usage: usage('plus', short), settings: { subscription: { ...subscription, graceDays: 0 } } }, origin);
  assert.equal(original.total, 888);
  assert.equal(original.baseline, 686);
  assert.deepEqual(original.steps.filter(step => step.kind === 'card').map(step => step.gain), [30, 96, 76]);
  assert.equal(original.steps.find(step => step.kind === 'renewal').at, subscription.end);
  const link = new URL(original.url);
  assert.equal(link.search, '');
  const encoded = new URLSearchParams(link.hash.slice(1)).get('prefill');
  const prefill = JSON.parse(Buffer.from(encoded, 'base64url').toString());
  assert.deepEqual(prefill, original.context.input);
  assert.equal(prefill.subscription.graceDays, 0);
  assert.ok(!Buffer.from(encoded, 'base64url').includes('example-card'));

  const later = await more({ context: original.context, action: 3, direction: 1 });
  const afterRenewal = await more({ context: later.context, action: 3, direction: 1 });
  assert.equal(later.total, original.total);
  assert.equal(later.steps.at(-1).window, '12/1 18:01 – 12/1 20:59');
  assert.equal(afterRenewal.total, original.total);
  assert.deepEqual(afterRenewal.steps.map(step => step.number ?? 'renewal'), [1, 2, 'renewal', 3]);
  assert.equal(afterRenewal.steps.at(-1).window, '12/8 13:01 – 12/8 15:59');
});

test('keeps three-day iOS grace in the prefill and subsequent alternatives', async () => {
  const original = await first({ usage: usage('plus', short), settings: { subscription } }, origin);
  const encoded = new URLSearchParams(new URL(original.url).hash.slice(1)).get('prefill');
  assert.equal(JSON.parse(Buffer.from(encoded, 'base64url')).subscription.graceDays, 3);
  assert.equal(original.total, 916);

  const next = await more({ context: original.context, action: 3, direction: 1 });
  assert.equal(next.total, original.total);
  assert.deepEqual(next.context.input.subscription, original.context.input.subscription);
  assert.notEqual(next.steps.find(step => step.number === 3).window, original.steps.find(step => step.number === 3).window);
});

test('can still make a weekly-only plan when there are zero available cards', async () => {
  const zero = usage('prolite', null, { availableCount: 0, credits: [] });
  const plan = await first({ usage: zero, settings: { subscription: { end: subscription.end } } }, origin);
  assert.equal(plan.context.input.short, null);
  assert.equal(plan.context.input.cards.length, 0);
  assert.equal(plan.total, plan.baseline);
});

test('reports an incomplete alternative search and can retry it', async t => {
  const plan = await first({ usage: usage('plus', short), settings: { subscription } }, origin);
  const liveFetch = globalThis.fetch;
  let fail = true;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (!fail) return liveFetch(url, options);
    const request = JSON.parse(options.body);
    assert.equal(request.operation, 'choices');
    assert.deepEqual(request.jobs, [{ action: 3, direction: 1 }]);
    const frames = [
      { type: 'progress', value: { action: 3, direction: 1, error: { message: 'Could not check this time window.' } } },
      { type: 'result', value: null },
    ];
    return new Response(frames.map(frame => JSON.stringify(frame) + '\n').join(''));
  });

  const next = { context: plan.context, action: 3, direction: 1 };
  await assert.rejects(more(next), /Could not check this time window/);
  fail = false;
  assert.equal((await more(next)).total, plan.total);
});
