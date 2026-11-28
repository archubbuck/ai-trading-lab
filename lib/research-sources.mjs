import { createDocumentIngestion, plainTextExtractor } from '@accelerate/data/document-ingestion';
import { createPostgresDocumentStore } from '@accelerate/data/document-ingestion/postgres';
import { artifactSha256 } from '@accelerate/data/provenance';
import { parseSearchTerms } from '@accelerate/data/search';
import { createPostgresSearchIndex } from '@accelerate/data/search/postgres';

const maxBytes = 64 * 1024;
const maxDocuments = 250;
const categories = new Set(['reddit', 'academic', 'sec', 'news', 'other']);
const versionId = /^[a-f0-9]{64}$/;

export class SourceInputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function validateSource(input) {
  const title = typeof input?.title === 'string' ? input.title.trim() : '';
  const text = typeof input?.text === 'string' ? input.text : '';
  const bytes = new TextEncoder().encode(text);
  if (!title || title.length > 180 || /[\u0000-\u001f]/u.test(title) ||
      !text.trim() || bytes.length > maxBytes || !categories.has(input?.category) || input.permitted !== true) {
    throw new SourceInputError('Supply a title, category, permitted-use confirmation and up to 64 KiB of plain text.');
  }

  let url;
  try {
    if (typeof input.url !== 'string' || input.url.length > 500) throw Error();
    url = new URL(input.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search) throw Error();
    url.hash = '';
  } catch {
    throw new SourceInputError('Use a canonical HTTPS source URL without credentials or query parameters.');
  }
  return { title, bytes, category: input.category, url: url.href };
}

async function scopeFor(tenantId) {
  return 'research:' + await artifactSha256(tenantId);
}

// The SDK ingestion contract only uses head and put. The same transaction
// commits the raw evidence, the SDK document and its searchable passages.
function evidenceObjects(tx, scope) {
  return {
    async head(key) {
      const { rows } = await tx.query(
        'SELECT octet_length(payload) AS size, sha256 FROM lab_research_source_objects WHERE scope=$1 AND key=$2',
        [scope, key]
      );
      return rows[0];
    },
    async put({ key, body, sha256 }) {
      await tx.query('INSERT INTO lab_research_source_objects (scope,key,sha256,payload) VALUES ($1,$2,$3,$4)',
        [scope, key, sha256, Buffer.from(body)]);
    }
  };
}

function summary(document) {
  const { id, sourceId, sourceVersion, rawSha256, textSha256, retrievedAt, metadata, chunks } = document;
  return {
    id, sourceId, sourceVersion, rawSha256, textSha256, retrievedAt,
    title: metadata.title, url: metadata.url, category: metadata.category,
    passageCount: chunks?.length ?? document.passageCount
  };
}

export async function importResearchSource(db, subject, input, { clock = () => new Date(), signal } = {}) {
  const { title, bytes, category, url } = validateSource(input);
  const scope = await scopeFor(subject.tenantId);
  const sourceId = await artifactSha256(url);
  const version = await artifactSha256(bytes);
  return db.transaction(async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [scope]);
    const scopedDb = { query: tx.query, transaction: operation => tx.savepoint(operation) };
    const documents = createPostgresDocumentStore(scopedDb, scope);
    const { rows } = await tx.query(`
      SELECT count(*)::int AS versions,
        count(*) FILTER (WHERE body->>'sourceId'=$2 AND body->>'sourceVersion'=$3)::int AS existing
      FROM accelerate_ingestion_documents WHERE scope=$1
    `, [scope, sourceId, version]);
    if (rows[0].versions >= maxDocuments && !rows[0].existing) {
      throw new SourceInputError('This tenant has reached its 250-version source limit.', 409);
    }

    const ingest = createDocumentIngestion({
      documents, objects: evidenceObjects(tx, scope), maxSourceBytes: maxBytes,
      maxTextChars: maxBytes, maxChunkChars: 1500, maxChunks: 100
    });
    const imported = await ingest({
      id: sourceId, version,
      async open() {
        return {
          body: new Response(bytes).body, size: bytes.length, contentType: 'text/plain',
          retrievedAt: clock().toISOString(), metadata: { title, url, category }
        };
      }
    }, plainTextExtractor, signal);

    if (!imported.chunks.length) throw new SourceInputError('The document contains no searchable text.');
    const index = createPostgresSearchIndex(scopedDb);
    if (!rows[0].existing) {
      for (const chunk of imported.chunks) {
        signal?.throwIfAborted();
        await index.upsert({
          id: imported.id + ':' + chunk.index, tenantId: scope, visibility: 'tenant',
          title: imported.metadata.title, text: chunk.text, tags: [imported.metadata.category],
          source: { id: 'document:' + imported.id, version: '1' },
          passage: { start: chunk.start, end: chunk.end }
        });
      }
    }
    return summary(imported);
  });
}

export async function listResearchSources(db, subject) {
  const scope = await scopeFor(subject.tenantId);
  const { rows } = await db.query(`
    SELECT body-'chunks' || jsonb_build_object('passageCount',jsonb_array_length(body->'chunks')) AS document
    FROM accelerate_ingestion_documents WHERE scope=$1
    ORDER BY body->>'retrievedAt' DESC,id DESC LIMIT $2
  `, [scope, maxDocuments]);
  return rows.map(row => summary(row.document));
}

export async function getResearchSource(db, subject, id) {
  if (!versionId.test(id ?? '')) throw new SourceInputError('Invalid source version.');
  const document = await createPostgresDocumentStore(db, await scopeFor(subject.tenantId)).get(id);
  return document ? { ...summary(document), passages: document.chunks } : null;
}

export async function searchResearchSources(db, subject, text, category) {
  if (typeof text !== 'string' || text.length > 120 || !parseSearchTerms(text).length ||
      (category && !categories.has(category))) throw new SourceInputError('Enter a search term and an optional source category.');
  return createPostgresSearchIndex(db).search(
    { tenantId: await scopeFor(subject.tenantId), principals: [] },
    { text, tags: category ? [category] : [], limit: 25 }
  );
}
