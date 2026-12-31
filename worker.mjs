import { handlePlan } from './api/plan.mjs';
import manual from './data/reset-announcements.json' with { type: 'json' };
import { appendVerified, mergeHistory, validate } from './announcement-history.mjs';
import { announcementResponse } from './announcement-response.mjs';
import { collectAnnouncements } from './reset-collector.mjs';

const key = 'reset-announcements.auto.json';

async function readAutomatic(kv) {
  const rows = await kv.get(key, 'json') ?? [];
  validate(rows);
  return rows;
}

async function catalog(kv) {
  try {
    return mergeHistory(manual, await readAutomatic(kv));
  } catch (error) {
    console.warn('Using bundled announcements', error.name);
    return manual;
  }
}

export async function refresh(kv, collect = collectAnnouncements) {
  // Only Cron writes to KV. Never replace unreadable history with an empty list.
  const rows = await readAutomatic(kv);
  const next = await appendVerified(collect, mergeHistory(manual, rows), { rows }, {
    write: updated => kv.put(key, JSON.stringify(updated)),
  });
  return next.length - rows.length;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const load = () => catalog(env.ANNOUNCEMENTS);
    switch (url.pathname) {
      case '/':
      case '/index.html':
      case '/codex-reset-cards.html':
      case '/zh/codex-reset-cards.html':
        if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
        return Response.redirect('https://codex-resetwise.pages.dev' + url.pathname + url.search, 307);
      case '/api/plan':
        if (!env.RESETWISE_PLAN_SECRET) return new Response('Missing RESETWISE_PLAN_SECRET', { status: 503 });
        return handlePlan(request, load);
      case '/api/announcements':
      case '/reset-announcements.json':
        return announcementResponse(request, load);
      default:
        return new Response(null, { status: 404 });
    }
  },

  async scheduled(_controller, env) {
    console.log('Added reset announcements:', await refresh(env.ANNOUNCEMENTS));
  },
};
