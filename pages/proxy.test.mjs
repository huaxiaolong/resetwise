import { test } from 'node:test';
import assert from 'node:assert/strict';
import proxy from './proxy.mjs';

test('Pages forwards the original API request and streaming response only on API routes', async () => {
  for (const path of ['/api/plan', '/api/announcements', '/reset-announcements.json?test=1', '/', '/app.js']) {
    const request = new Request('https://codex-resetwise.pages.dev' + path,
      path === '/api/plan' ? { method: 'POST', body: '{}' } : {});
    const stream = new Response(new ReadableStream());
    const response = await proxy.fetch(request, {
      API: { fetch(req) { assert.equal(req, request); return stream; } },
      ASSETS: { fetch: () => 'static' },
    });
    assert.equal(response, ['/', '/app.js'].includes(path) ? 'static' : stream);
  }
});
