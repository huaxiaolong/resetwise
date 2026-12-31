import { copyFile, cp, readFile, writeFile } from 'node:fs/promises';

const output = new URL('./dist/', import.meta.url);
await cp(new URL('../public/', import.meta.url), output, { recursive: true });
for (const path of ['index.html', 'codex-reset-cards.html', 'zh/codex-reset-cards.html', 'app.js', 'sitemap.xml', 'robots.txt']) {
  const file = new URL(path, output);
  const source = await readFile(file, 'utf8');
  // Pages serves HTML on extensionless URLs. Keep Vercel and the local server unchanged.
  await writeFile(file, source.replaceAll('https://codex-resetwise.vercel.app', 'https://codex-resetwise.pages.dev')
    .replaceAll('/codex-reset-cards.html', '/codex-reset-cards'));
}
await writeFile(new URL('404.html', output), '<!doctype html><title>404</title><a href="/">Resetwise</a>');
await copyFile(new URL('./proxy.mjs', import.meta.url), new URL('_worker.js', output));
await writeFile(new URL('_routes.json', output), JSON.stringify({
  version: 1, include: ['/api/*', '/reset-announcements.json'], exclude: [],
}));
