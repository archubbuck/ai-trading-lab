import { createHttpClient } from '@accelerate/http/client';
import { createRateLimiter } from '@accelerate/http/rate-limit';
import { createPostgresQuotaStore } from '@accelerate/http/rate-limit/postgres';

export const discoveryLimit = 10;
const doiPattern = /^10\.\d{4,9}\/[a-z0-9._;()/:+\-]{1,160}$/i;

export function normalizeDiscoveryItems(items) {
  if (!Array.isArray(items) || items.length > discoveryLimit) throw Error('Invalid discovery response');
  const records = new Map();
  for (const item of items) {
    const doi = typeof item?.DOI === 'string' ? item.DOI.trim().toLowerCase() : '';
    const title = Array.isArray(item?.title) && typeof item.title[0] === 'string' ? item.title[0].trim() : '';
    if (!doiPattern.test(doi) || !title || records.has(doi)) continue;
    records.set(doi, {
      doi, title: title.slice(0, 250),
      url: 'https://doi.org/' + doi.split('/').map(encodeURIComponent).join('/')
    });
  }
  return [...records.values()];
}

export async function fetchCrossref(db, { topic, start, end }, signal) {
  const limiter = createRateLimiter(createPostgresQuotaStore(db));
  const permit = await limiter.consume({ partition: 'crossref', rules: [
    { scope: 'discovery', algorithm: 'sliding-window', limit: 6, periodMs: 60000 }
  ] });
  if (!permit.allowed) throw Error('Crossref discovery quota temporarily exhausted');
  const params = new URLSearchParams({
    'query.bibliographic': topic, filter: 'from-index-date:' + start + ',until-index-date:' + end,
    rows: String(discoveryLimit), select: 'DOI,title'
  });
  const client = createHttpClient({
    baseUrl: 'https://api.crossref.org', timeoutMs: 8000, maxResponseBytes: 256 * 1024,
    fetch: (url, options) => fetch(url, { ...options, redirect: 'error', cache: 'no-store' })
  });
  const result = await client.send({ method: 'GET', url: '/works?' + params.toString(), signal, headers: { accept: 'application/json' } });
  if (result.status !== 200 || result.body?.status !== 'ok') throw Error('Crossref discovery unavailable');
  return result.body.message?.items;
}
