export function validate(rows) {
  if (!Array.isArray(rows) || !rows.every(row => row && /^\d{15,22}$/.test(row.id)
    && typeof row.id === 'string' && row.sourceUrl === 'https://x.com/thsottiaux/status/' + row.id
    && typeof row.text === 'string' && row.text.trim()
    && ['exact', 'approximate'].includes(row.precision) && row.status === 'scheduled'
    && [row.postedAt, row.resetAt].every(date => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(date))
    && Date.parse(row.postedAt) < Date.parse(row.resetAt) && Date.parse(row.resetAt) % 60000 === 0)) {
    throw Error('Invalid automatic reset history');
  }
}

export function mergeHistory(manual, automatic) {
  // Git can replace a whole source post, or revise an earlier event under its original ID.
  const sources = new Set(manual.map(row => row.sourceUrl));
  const merged = [...manual];
  for (const row of automatic) {
    if (sources.has(row.sourceUrl)) continue;
    if (manual.some(edit => edit.id === row.id && edit.postedAt <= row.postedAt)) continue;
    merged.push(row);
    sources.add(row.sourceUrl);
  }
  return merged.sort((a, b) => a.postedAt.localeCompare(b.postedAt));
}

export async function appendVerified(collect, known, previous, store) {
  const candidates = await collect(known);
  validate(candidates);
  const seen = new Set([...known, ...previous.rows].map(row => row.sourceUrl));
  const next = [...previous.rows];
  for (const row of candidates) {
    if (seen.has(row.sourceUrl)) continue;
    next.push(row);
    seen.add(row.sourceUrl);
  }
  if (next.length > previous.rows.length) await store.write(next, previous.etag);
  return next;
}
