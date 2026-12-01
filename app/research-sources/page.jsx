'use client';

import { useEffect, useState } from 'react';

const sourceCategories = [['reddit', 'Reddit'], ['academic', 'Academic'], ['sec', 'SEC'], ['news', 'News'], ['other', 'Other']];

async function draftRequest(query = '', method, input) {
  const response = await fetch('/api/research-drafts' + query, {
    cache: 'no-store', method, ...(input && {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input)
    })
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}

const jobStatus = {
  running: 'Queued or running', unwinding: 'Finalizing', 'awaiting-review': 'Awaiting independent review',
  approved: 'Approved for research', rejected: 'Rejected', insufficient: 'Insufficient evidence',
  blocked: 'Blocked', failed: 'Failed', cancelled: 'Cancelled'
};
const blockage = {
  'budget-exhausted': 'Research budget is exhausted or missing.', 'attempt-recorded': 'A prior provider attempt needs reconciliation.',
  'invalid-draft': 'The model response did not validate against the source.',
  'settings-changed': 'Drafting is disabled or the model pricing configuration changed.',
  'source-unavailable': 'The saved source passage is unavailable.'
};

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
  const [jobs, setJobs] = useState(null);
  const [job, setJob] = useState(null);
  const [reviewReason, setReviewReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request('', { signal: controller.signal }).then(result => setDocuments(result.documents)).catch(e => {
      if (!controller.signal.aborted) setError(e.message);
    });
    fetch('/api/research-drafts', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : { enabled: false })
      .then(data => { setDraftEnabled(data.enabled === true); setJobs(data.jobs ?? null); })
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
  }

  async function openJob(id) {
    const result = await draftRequest('?id=' + encodeURIComponent(id));
    setJob(result.job);
    setReviewReason('');
  }

  async function refreshJobs() {
    const result = await draftRequest();
    setDraftEnabled(result.enabled);
    setJobs(result.jobs);
  }

  function queue(passageIndex) {
    run(async () => {
      const result = await draftRequest('', 'POST', { id: selected.id, passageIndex });
      setJob(result.job);
      setReviewReason('');
      await refreshJobs();
    });
  }

  function changeJob(action, decision) {
    run(async () => {
      const result = await draftRequest('', 'PATCH', { id: job.id, action, decision, reason: reviewReason });
      setJob(result.job);
      setReviewReason('');
      await refreshJobs();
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
    <header><div><h1>Research sources</h1><a href="/backtests">Research home</a> · <a href="/research-discovery">Source discovery</a> · <a href="/reports">Daily reports</a></div></header>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Working…</p>}
    {jobs && <section className="panel">
      <h2>Draft jobs</h2>
      <button disabled={busy} onClick={() => run(refreshJobs)}>Refresh jobs</button>
      {jobs.length === 0 ? <p>No draft jobs yet.</p> : <ul>{jobs.map(item => <li key={item.id}>
        <button disabled={busy} onClick={() => run(() => openJob(item.id))}>
          {documents?.find(document => document.id === item.sourceId)?.title ?? 'Saved source'} · Passage {item.passageIndex + 1}
        </button>{' '}{jobStatus[item.status] ?? item.status}
      </li>)}</ul>}
      {job && <section aria-label="Selected draft job">
        <h3>{jobStatus[job.status] ?? job.status}</h3>
        {job.blockage && <p>{blockage[job.blockage]}</p>}
        {job.draft?.status === 'candidate' && <>
          <p>{job.draft.hypothesis}</p><blockquote>{job.draft.citation.quote}</blockquote>
          <small>Characters {job.draft.citation.start}–{job.draft.citation.end} · Passage {job.passageIndex + 1}</small>{' '}
          <button disabled={busy} onClick={() => run(() => open(job.sourceId))}>Open source version</button>
        </>}
        {job.review && <p>Review reason · {job.review.reason}</p>}
        {job.canAdvance && <button disabled={busy} onClick={() => changeJob('advance')}>Advance job</button>}{' '}
        {job.canCancel && <button disabled={busy} onClick={() => changeJob('cancel')}>Cancel job</button>}
        {job.canReview && <div>
          <p><label>Review reason <textarea value={reviewReason} onChange={event => setReviewReason(event.target.value)} maxLength={500} /></label></p>
          <button disabled={busy || !reviewReason.trim()} onClick={() => changeJob('review', 'approved')}>Approve for research</button>{' '}
          <button disabled={busy || !reviewReason.trim()} onClick={() => changeJob('review', 'rejected')}>Reject draft</button>
        </div>}
      </section>}
    </section>}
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
          {draftEnabled && <button disabled={busy} onClick={() => queue(passage.index)}>Queue draft with OpenAI</button>}
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{passage.text}</p>
        </article>)}
      </section>}
    </>}
  </main>;
}
