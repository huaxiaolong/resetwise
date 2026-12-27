import { readFile, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import catalog from './public/reset-catalog.js';
import { randomUUID } from 'node:crypto';

export function localStore(file = fileURLToPath(new URL('./data/reset-announcements.auto.json', import.meta.url))) {
  return {
    async read() {
      try { return { rows: JSON.parse(await readFile(file, 'utf8')) }; }
      catch (error) {
        if (error.code === 'ENOENT') return { rows: null };
        throw error;
      }
    },
    async write(rows) {
      const temp = file + '.' + randomUUID();
      await writeFile(temp, JSON.stringify(rows, null, 2) + '\n');
      await rename(temp, file);
    },
  };
}

function blobStore(filename) {
  return {
    async read() {
      const { get } = await import('@vercel/blob');
      const result = await get(filename, {
        access: 'private', token: privateToken, useCache: false, abortSignal: AbortSignal.timeout(2500),
      });
      if (!result) return { rows: null };
      return { rows: await new Response(result.stream).json(), etag: result.blob.etag };
    },
    async write(rows, etag) {
      const { put } = await import('@vercel/blob');
      await put(filename, JSON.stringify(rows), {
        access: 'private', token: privateToken, addRandomSuffix: false, contentType: 'application/json',
        allowOverwrite: Boolean(etag), ifMatch: etag,
        abortSignal: AbortSignal.timeout(5000),
      });
    },
  };
}

const snapshot = localStore(fileURLToPath(new URL('./data/reset-announcements.snapshot.json', import.meta.url)));
const production = process.env.VERCEL_ENV === 'production';
const privateToken = process.env.BLOB_READ_WRITE_TOKEN;

// Preview builds must never publish into the production store.
export const storage = process.env.VERCEL_ENV || process.env.VERCEL ? {
  snapshot,
  automatic: production && privateToken ? blobStore('reset-announcements.auto.json') : null,
  published: production && privateToken ? blobStore : null,
} : {
  snapshot, automatic: localStore(),
  published: key => localStore(fileURLToPath(new URL('./data/' + key, import.meta.url))),
};

export async function readPublished(stores = storage) {
  const { rows: bundle } = await stores.snapshot.read();
  if (!stores.published) return bundle.rows;
  try {
    const { rows } = await stores.published(bundle.key).read();
    if (catalog.validCatalog(rows) && rows.length >= bundle.rows.length) return rows;
  } catch (error) {
    console.warn('Using bundled announcements', error.name);
  }
  return bundle.rows;
}
