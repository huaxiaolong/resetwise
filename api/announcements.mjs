import { readPublished } from '../reset-storage.mjs';

export default {
  async fetch(request) {
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    if (new URL(request.url).search) {
      return new Response(null, { status: 308, headers: { Location: '/reset-announcements.json' } });
    }
    const headers = { 'Cache-Control': 'public, max-age=0, s-maxage=900', 'Content-Type': 'application/json; charset=utf-8' };
    return new Response(request.method === 'HEAD' ? null : JSON.stringify(await readPublished()), { headers });
  },
};
