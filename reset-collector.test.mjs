import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectAnnouncements } from './reset-collector.mjs';

const latest = {
  id: '2136995950824673692',
  postedAt: '2026-12-27T01:21:52Z',
  text: 'Plus reset got a bit stuck, but done now. Tomorrow there is another one to celebrate the holidays. Lands by 4pm PST.',
};
const author = { id: '1953337039510003712', screen_name: 'thsottiaux' };
const link = id => 'https://x.com/thsottiaux/status/' + id;
const now = Date.parse('2026-12-27T03:40:00Z');

function fixture({ id, postedAt, text } = latest) {
  const tweet = { id, author, text, created_timestamp: Date.parse(postedAt) / 1000 };
  const hits = [];
  async function fetchImpl(url, { signal, redirect }) {
    assert.ok(signal instanceof AbortSignal);
    assert.equal(redirect, 'error');
    if (url === 'https://t.me/s/codexresetalerts' || url === 'https://ai-resets.com/') {
      return new Response(`<a href="${link(id)}">Third-party prediction</a>`);
    }
    hits.push(url);
    return Response.json({ tweet });
  }
  return { now, hits, tweet, fetchImpl };
}

test('uses the verified post, merges both discovery sources and skips known links including manual revisions', async () => {
  const options = fixture();
  const [notice] = await collectAnnouncements([], options);
  assert.equal(notice.id, latest.id);
  assert.equal(notice.text, latest.text);
  assert.equal(notice.sourceUrl, link(latest.id));
  assert.equal(notice.postedAt, latest.postedAt);
  assert.equal(notice.resetAt, '2026-12-28T00:00:00Z');
  assert.equal(notice.precision, 'approximate');
  assert.equal(notice.status, 'scheduled');
  assert.deepEqual(await collectAnnouncements([{ ...notice, id: 'old-id', status: 'withdrawn' }], options), []);
  assert.deepEqual(await collectAnnouncements([notice], options), []);
  assert.deepEqual(options.hits, ['https://api.fxtwitter.com/thsottiaux/status/' + latest.id]);
});

test('handles before, around and by, including the previous US calendar date and daylight saving', async () => {
  const examples = [
    ['2026-12-25T19:39:35Z', 'Reset lands before 1pm PST today. Hope you have a fabulous day.', '2026-12-25T21:00:00Z'],
    ['2026-12-01T06:13:50Z', "Global reset tomorrow around 4pm PST. We're so back", '2026-12-02T00:00:00Z'],
    ['2026-12-19T05:41:43Z', 'OK fine. Reset landing tomorrow by 4pm PST. Merry GPT-6.3 Astra.', '2026-12-20T00:00:00Z'],
    ['2026-12-25T22:49:48Z', 'Mostly propagated. Second reset landing tomorrow by 4pm PST. Enjoy the holidays. https://t.co/eERjrvivMD', '2026-12-27T00:00:00Z'],
    ['2026-07-14T06:00:00Z', 'Codex reset tomorrow by 12:30 pm PDT.', '2026-07-14T19:30:00Z'],
    ['2026-07-14T18:00:00Z', 'We will reset Codex limits today by 1pm PDT.', '2026-07-14T20:00:00Z'],
    ['2026-03-08T03:00:00Z', 'Reset coming tomorrow by 4pm PDT.', '2026-03-08T23:00:00Z'],
  ];
  for (const [postedAt, text, expected] of examples) {
    const id = String(BigInt(Date.parse(postedAt) - 1288834974657) << 22n);
    const options = fixture({ id, postedAt, text });
    const [notice] = await collectAnnouncements([], { ...options, now: Date.parse(postedAt) + 1000 });
    assert.equal(notice?.resetAt, expected, text);
  }
});

test('accepts clear future commitments and distinguishes a fixed time from a deadline', async () => {
  for (const [text, precision] of [
    ["We'll reset tomorrow by 4pm PST.", 'approximate'],
    ['Next reset tomorrow at 4 PM PST!', 'exact'],
    ['Tomorrow, we reset again at 4pm PST. Happy holidays!', 'exact'],
    ['Reset coming tomorrow by 4pm PST.', 'approximate'],
    ['We’ll reset Codex rate limits tomorrow around 4pm PST.', 'approximate'],
  ]) {
    const [notice] = await collectAnnouncements([], fixture({ ...latest, text }));
    assert.equal(notice?.resetAt, '2026-12-28T00:00:00Z', text);
    assert.equal(notice.precision, precision, text);
  }
});

test('rejects spoofed posts, stale timestamps, elapsed resets and ambiguous texts', async () => {
  for (const change of [
    { id: '1' }, { author: { ...author, id: '1' } }, { author: { ...author, screen_name: 'other' } },
    { created_timestamp: now / 1000 }, { text: null },
  ]) {
    const options = fixture();
    Object.assign(options.tweet, change);
    assert.deepEqual(await collectAnnouncements([], options), []);
  }
  assert.deepEqual(await collectAnnouncements([], { ...fixture(), now: Date.parse('2026-12-28T00:00:00Z') }), []);
  for (const text of [
    'No reset tomorrow by 4pm PST.', 'Reset tomorrow by 4pm PST?', 'We might reset tomorrow by 4pm PST.',
    'We will not reset Codex limits tomorrow by 4pm PST.', 'If we reset tomorrow by 4pm PST.',
    'Reset tomorrow by 4pm PST. Cancelled.', 'Reset tomorrow by 4pm PST, moved to 5pm PST.',
    'Reset tomorrow by 4pm PST. Reset today by 2pm PST.', 'Password reset tomorrow by 4pm PST.',
    'Reset tomorrow by 4pm.', 'Reset tomorrow by 4pm PDT.', 'Reset tomorrow by 4:78pm PST.',
    'Tomorrow, we reset again. By EOD.', 'Plus reset got a bit stuck, but done now.',
  ]) {
    assert.deepEqual(await collectAnnouncements([], fixture({ ...latest, text })), [], text);
  }
});

test('tolerates one unavailable discovery site and reports total outages', async () => {
  const options = fixture();
  const down = () => new Response('', { status: 503 });
  const fetchImpl = (url, init) => url.includes('t.me/') ? down() : options.fetchImpl(url, init);
  assert.equal((await collectAnnouncements([], { now, fetchImpl })).length, 1);
  await assert.rejects(collectAnnouncements([], { now, fetchImpl: down }), /discover/i);
  await assert.rejects(collectAnnouncements([], { now, fetchImpl: () => new Response('unrecognized page') }), /discover/i);
  await assert.rejects(collectAnnouncements([], {
    now, fetchImpl: (url, init) => url.includes('fxtwitter') ? down() : options.fetchImpl(url, init),
  }), /verif/i);
});

const reply = {
  id: '2137714741552595054', postedAt: '2026-12-29T00:58:05Z',
  text: '@mgeorgi We will reset again tomorrow',
};
const telegram = (id, time = 'Dec 30, 08:00') =>
  `<div class="tgme_widget_message_text js-message_text">93% chance of another Codex reset by ${time} UTC<br/><a href="${link(id)}">X</a></div>`;
const radar = (id, time = '12月30日 16:00') =>
  `<div class="signal-watch-summary"><span>参考时间 ${time} 左右</span></div><div class="signal-evidence is-tibo"><a href="${link(id)}">X</a></div>`;

function fromPages(tg, ai, post = reply) {
  const options = fixture(post);
  return collectAnnouncements([], {
    now: Date.parse(post.postedAt) + 1000,
    fetchImpl: (url, init) => url.includes('fxtwitter') ? options.fetchImpl(url, init)
      : new Response(url.includes('t.me/') ? tg : ai),
  });
}

test('uses a linked estimate from either source for a verified untimed reply', async () => {
  const tg = telegram(reply.id), ai = radar(reply.id);
  for (const pages of [[tg, ''], ['', ai], [tg, ai]]) {
    const [notice] = await fromPages(...pages);
    assert.equal(notice?.resetAt, '2026-12-30T08:00:00Z');
    assert.equal(notice.precision, 'approximate');
    assert.equal(notice.text, reply.text);
    assert.equal(notice.sourceUrl, link(reply.id));
  }
  const [exact] = await fromPages(tg, ai, { ...reply, text: reply.text + ' at 4pm PST.' });
  assert.equal(exact.resetAt, '2026-12-30T00:00:00Z');
  assert.equal(exact.precision, 'exact');
});

test('keeps estimates scoped to the post and rejects conflicts, wrong days and ambiguous statements', async () => {
  const tg = telegram(reply.id);
  const bare = `<a href="${link(reply.id)}">X</a>`;
  assert.deepEqual(await fromPages(telegram(latest.id) + bare, radar(latest.id) + bare), []);
  assert.deepEqual(await fromPages(tg, radar(reply.id, '12月30日 15:00')), []);
  assert.deepEqual(await fromPages(telegram(reply.id, 'Dec 31, 08:00'), ''), []);
  for (const text of ['We might reset tomorrow', 'We will reset again tomorrow?', 'Reset tomorrow at 4pm', 'No reset tomorrow']) {
    assert.deepEqual(await fromPages(tg, '', { ...reply, text }), []);
  }
});

test('resolves a yearless January estimate across New Year', async () => {
  const postedAt = '2026-12-31T01:00:00Z';
  const id = String(BigInt(Date.parse(postedAt) - 1288834974657) << 22n);
  const [notice] = await fromPages(telegram(id, 'Jan 1, 08:00'), radar(id, '1月1日 16:00'), { ...reply, postedAt, id });
  assert.equal(notice?.resetAt, '2027-01-01T08:00:00Z');
});
