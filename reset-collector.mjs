const sources = ['https://t.me/s/codexresetalerts', 'https://ai-resets.com/'];
const sourceUrl = id => 'https://x.com/thsottiaux/status/' + id;
const pacific = { timeZone: 'America/Los_Angeles' };
const pacificDate = new Intl.DateTimeFormat('en-CA', pacific);
const pacificTime = new Intl.DateTimeFormat('en-GB', { ...pacific, hour: '2-digit', minute: '2-digit' });
const iso = ms => new Date(ms).toISOString().replace('.000Z', 'Z');
const day = 86_400_000;

// X post IDs encode the UTC creation time in their upper bits.
function published(id) {
  return Math.floor((Number(BigInt(id) >> 22n) + 1288834974657) / 1000) * 1000;
}

async function read(url, fetchImpl) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(4000), redirect: 'error' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

async function discover(url, fetchImpl) {
  const html = await (await read(url, fetchImpl)).text();
  const links = /href=["']https:\/\/x\.com\/thsottiaux\/status\/(\d{19})["'?#]/gi;
  return Array.from(html.matchAll(links), match => match[1]);
}

// Accept whole statements only. Unrecognized wording, corrections, questions and
// multiple dates are left to the manually maintained history.
function schedule(text, posted) {
  const sentence = text.toLowerCase().trim().replace(/’/g, "'").replace(/\s+/g, ' ')
    .replace(/ https:\/\/t\.co\/\w+$/, '')
    .replace(/[.!] (?:we're so back|merry gpt-[\d.]+ astra|hope you have a (?:fabulous|great|good) day|enjoy(?: the holidays)?|happy (?:holidays|new year))[.!]?$/, '')
    .replace(/[.!]$/, '')
    .replace(/^(?:ok fine|mostly propagated)\. /, '')
    .replace(/^(?:plus |codex )?reset (?:got a bit stuck, but done now|done|complete)\. tomorrow there is another one(?: to celebrate the holidays)?\. lands /, 'reset tomorrow ')
    .replace(/^((?:today|tomorrow),? )?we(?:'ll| will)? reset(?: codex (?:usage |rate )?limits)?(?: again)? /, '$1reset ')
    .replace(/^(today|tomorrow),? (?:reset|there is another reset) /, 'reset $1 ');
  const announcement = /^(?:(?:the )?(?:global|next|second|another|codex) )?reset(?: lands| will land|(?: is)? (?:landing|coming))? (.+)$/.exec(sentence);
  if (!announcement) return;
  const match = /^(?:(today|tomorrow) )?(by|before|around|at) (1[0-2]|[1-9])(?::([0-5]\d))? ?(am|pm) (pst|pdt)(?: (today|tomorrow))?$/.exec(announcement[1]);
  if (!match) return;
  const [, first, qualifier, hour, minute = 0, half, zone, last] = match;
  if (Boolean(first) === Boolean(last)) return;
  const date = Date.parse(pacificDate.format(posted)) + ((first || last) === 'tomorrow' ? day : 0);
  const clock = (+hour % 12 + (half === 'pm' ? 12 : 0)) * 60 + Number(minute);
  const at = date + (clock + (zone === 'pst' ? 480 : 420)) * 60_000;
  // Check the stated offset on the target day, including DST transitions.
  if (pacificTime.format(at) !== iso(date + clock * 60_000).slice(11, 16)) return;
  const timing = { resetAt: iso(at), precision: qualifier === 'at' ? 'exact' : 'approximate' };
  if (qualifier === 'before' || qualifier === 'by') {
    timing.note = 'The post gives a deadline. Resetwise uses that deadline as the planning estimate.';
  }
  return timing;
}

async function verify(id, now, fetchImpl) {
  const response = await read('https://api.fxtwitter.com/thsottiaux/status/' + id, fetchImpl);
  const { tweet } = await response.json();
  const posted = published(id);
  if (tweet?.id !== id || tweet.author?.id !== '1953337039510003712' ||
      tweet.author.screen_name !== 'thsottiaux' || tweet.created_timestamp !== posted / 1000 ||
      typeof tweet.text !== 'string' || tweet.text.length > 1000) return;
  const timing = schedule(tweet.text, posted);
  if (!timing || Date.parse(timing.resetAt) <= now) return;
  return { id, sourceUrl: sourceUrl(id), text: tweet.text, postedAt: iso(posted), ...timing, status: 'scheduled' };
}

export async function collectAnnouncements(known, { fetchImpl = fetch, now = Date.now() } = {}) {
  const pages = await Promise.allSettled(sources.map(url => discover(url, fetchImpl)));
  const ids = new Set(pages.flatMap(page => page.value ?? []));
  if (!ids.size) throw new Error('Could not discover Tibo posts from either source');
  const seen = new Set(known.flatMap(record => [record.id, record.sourceUrl]));
  const candidates = [...ids].filter(id => !seen.has(id) && !seen.has(sourceUrl(id)) &&
    published(id) <= now && published(id) >= now - 3 * day).sort().slice(-6);
  const results = await Promise.allSettled(candidates.map(id => verify(id, now, fetchImpl)));
  if (results.length && results.every(result => result.status === 'rejected')) {
    throw new Error('Could not verify any candidate Tibo posts');
  }
  return results.map(result => result.value).filter(Boolean);
}
