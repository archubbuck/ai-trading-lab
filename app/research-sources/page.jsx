'use client';

import { useEffect, useState } from 'react';

const sourceCategories = [['reddit', 'Reddit'], ['academic', 'Academic'], ['sec', 'SEC'], ['news', 'News'], ['other', 'Other']];

async function request(query = '', init) {
  const response = await fetch('/api/research-sources' + query, { cache: 'no-store', ...init });
  const body = await response.json();
  if (!response.ok) throw Error(response.status === 403 ? 'Sign in with the required research permissions.' : body.error);
  return body;
}

export default function ResearchSources() {
  const [documents, setDocuments] = useState(null);
  const [selected, setSelected] = useState(null);
  const [hits, setHits] = useState(null);
  const [draftEnabled, setDraftEnabled] = useState(false);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request('', { signal: controller.signal }).then(result => setDocuments(result.documents)).catch(e => {
      if (!controller.signal.aborted) setError(e.message);
    });
    fetch('/api/research-drafts', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : { enabled: false })
      .then(data => setDraftEnabled(data.enabled === true))
      .catch(() => {});
    return () => controller.abort();
  }, []);

  async function run(action) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function open(id) {
    const result = await request('?id=' + encodeURIComponent(id));
    setSelected(result.document);
    setDraft(null);
  }

  function generate(passageIndex) {
    run(async () => {
      const response = await fetch('/api/research-drafts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: selected.id, passageIndex })
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error);
      setDraft(result.draft);
    });
  }

  function search(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    run(async () => {
      const result = await request('?' + new URLSearchParams(form));
      setHits(result.hits);
    });
  }

  function ingest(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = Object.fromEntries(new FormData(form));
    payload.permitted = payload.permitted === 'on';
    run(async () => {
      const result = await request('', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      form.reset();
      setDocuments((await request()).documents);
      await open(result.document.id);
    });
  }

  return <main>
    <header><div><h1>Research sources</h1><a href="/">Research home</a></div></header>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Working…</p>}
    {documents !== null && <>
      <section className="panel">
        <h2>Search passages</h2>
        <form onSubmit={search}>
          <label>Terms <input name="q" required maxLength={120} /></label>{' '}
          <label>Category <select name="category"><option value="">All sources</option>
            {sourceCategories.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select></label>{' '}
          <button disabled={busy}>Search</button>
        </form>
        {hits?.length === 0 && <p>No matching passages.</p>}
        {hits?.map(({ passage }) => <article key={passage.id}>
          <h3><button disabled={busy} onClick={() => run(() => open(passage.source.id.slice('document:'.length)))}>{passage.title}</button></h3>
          <p>{passage.text}</p>
          <small>Characters {passage.passage.start}–{passage.passage.end}</small>
        </article>)}
      </section>
      <section className="panel">
        <h2>Import a source</h2>
        <form onSubmit={ingest}>
          <p><label>Title <input name="title" required maxLength={180} /></label></p>
          <p><label>Category <select name="category" required>{sourceCategories.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label></p>
          <p><label>Canonical HTTPS URL <input name="url" type="url" required maxLength={500} /></label></p>
          <p><label>Plain text <textarea name="text" required rows={8} maxLength={65536} /></label></p>
          <p><label><input name="permitted" type="checkbox" required /> I have permission to store and use this text for research.</label></p>
          <button disabled={busy}>Import version</button>
        </form>
      </section>
      <section className="panel">
        <h2>Source versions</h2>
        {documents.length === 0 ? <p>No source versions yet.</p> :
          <ul>{documents.map(doc => <li key={doc.id}>
            <button disabled={busy} onClick={() => run(() => open(doc.id))}>{doc.title}</button>{' '}
            · {doc.category} · {new Date(doc.retrievedAt).toLocaleString()}
          </li>)}</ul>}
      </section>
      {selected && <section className="panel">
        <h2>{selected.title}</h2>
        <dl>
          <dt>Source URL</dt><dd style={{ overflowWrap: 'anywhere' }}>{selected.url}</dd>
          <dt>Retrieved</dt><dd>{new Date(selected.retrievedAt).toLocaleString()}</dd>
          <dt>Document reference</dt><dd style={{ overflowWrap: 'anywhere' }}><code>document:{selected.id}</code></dd>
          <dt>Raw SHA-256</dt><dd style={{ overflowWrap: 'anywhere' }}><code>{selected.rawSha256}</code></dd>
          <dt>Text SHA-256</dt><dd style={{ overflowWrap: 'anywhere' }}><code>{selected.textSha256}</code></dd>
        </dl>
        {selected.passages.map(passage => <article key={passage.index}>
          <h3>Characters {passage.start}–{passage.end}</h3>
          {draftEnabled && <button disabled={busy} onClick={() => generate(passage.index)}>Generate research draft</button>}
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{passage.text}</p>
        </article>)}
        {draft && <section aria-label="AI research draft">
          <h3>Unreviewed research draft</h3>
          {draft.status === 'candidate' ? <>
            <p>{draft.hypothesis}</p><blockquote>{draft.citation.quote}</blockquote>
            <small>Characters {draft.citation.start}–{draft.citation.end} · Passage {draft.source.passageIndex + 1}</small>
          </> : <p>The passage did not support a draft hypothesis.</p>}
        </section>}
      </section>}
    </>}
  </main>;
}
