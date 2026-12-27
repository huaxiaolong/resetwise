import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { storage } from './reset-storage.mjs';

function validate(rows) {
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

async function appendVerified(collect, known, previous, store) {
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

export async function publishHistory({ manual, stores = storage, build = false, collect } = {}) {
  manual ??= JSON.parse(await readFile(new URL('./data/reset-announcements.json', import.meta.url), 'utf8'));
  // A deployment with a Git correction must never see the previous deployment's CDN entry.
  const revision = createHash('sha256').update(JSON.stringify(manual)).digest('hex').slice(0, 20);
  const key = 'reset-announcements.' + revision + '.json';
  const output = stores.published?.(key);
  let merged = manual;
  let added = 0;
  let failure;
  try {
    // Read the output version first so a delayed publisher cannot clobber a concurrent write.
    const current = await output?.read().catch(error => { failure = error; });
    let previous = { rows: [] };
    if (stores.automatic) {
      previous = await stores.automatic.read();
      if (previous.rows === null) previous.rows = [];
      validate(previous.rows);
    } else if (output || !build) {
      throw Error('Missing private reset storage');
    }
    merged = mergeHistory(manual, previous.rows);
    if (collect) {
      try {
        const next = await appendVerified(collect, merged, previous, stores.automatic);
        added = next.length - previous.rows.length;
        if (added) merged = mergeHistory(manual, next);
      } catch (error) {
        // Repair missing output from the last verified input even if the scraper is down.
        failure = error;
      }
    }
    if (current && JSON.stringify(current.rows) !== JSON.stringify(merged)) {
      await output.write(merged, current.etag);
    }
    if (!output && !build) throw Error('Missing merged reset storage');
  } catch (error) {
    failure = error;
  }
  if (build) await stores.snapshot.write({ key, rows: merged });
  if (failure) {
    if (!build) throw failure;
    console.warn('Announcement build used bundled fallback:', failure.message);
  }
  return added;
}
