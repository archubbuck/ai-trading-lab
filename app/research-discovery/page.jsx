'use client';

import { useEffect, useState } from 'react';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

async function request(input, signal) {
  const response = await fetch('/api/research-discovery', {
    cache: 'no-store', signal, ...(input && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })
  });
  const result = await response.json();
  if (!response.ok) throw Error(response.status === 403 ? 'Sign in as a research reviewer.' : result.error);
  return result;
}

export default function ResearchDiscovery() {
  const [data, setData] = useState(null);
  const [topic, setTopic] = useState('');
  const [weekday, setWeekday] = useState(1);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(null);
  const [reason, setReason] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    request(null, controller.signal).then(result => {
      setData(result);
      if (result.settings) {
        setTopic(result.settings.topic);
        setWeekday(result.settings.weekday);
        setEnabled(result.settings.enabled);
      }
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, []);

  async function run(input) {
    setBusy(true);
    setError('');
    try {
      setData(await request(input));
      if (input?.action === 'review') setReview(null);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }

  return <main>
    <header><div><h1>Source discovery</h1><a href="/research-sources">Research sources</a></div></header>
    {error && <p role="alert">{error}</p>}
    {busy && <p role="status">Working…</p>}
    {data && <>
      <section className="panel">
        <h2>Weekly Crossref search</h2>
        <p>Automatic discovery is {data.automatic ? 'enabled' : 'disabled'} for this deployment.</p>
        <form onSubmit={event => {
          event.preventDefault();
          run({ action: 'save', topic, weekday, enabled });
        }}>
          <p><label>Search topic <input required minLength={3} maxLength={100} value={topic} onChange={event => setTopic(event.target.value)} /></label></p>
          <p><label>Day at 03:00 UTC <select value={weekday} onChange={event => setWeekday(Number(event.target.value))}>
            {weekdays.map((name, day) => <option value={day} key={name}>{name}</option>)}
          </select></label></p>
          <p><label><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /> Enable weekly search</label></p>
          <button disabled={busy}>Save schedule</button>{' '}
          <button type="button" disabled={busy || !data.settings} onClick={() => run({ action: 'queue' })}>Queue weekly search</button>{' '}
          <button type="button" disabled={busy} onClick={() => run()}>Refresh</button>
        </form>
        {data.automatic && data.settings?.enabled && data.settings.nextAt > 0 &&
          <p>Next due {new Date(data.settings.nextAt).toLocaleString()}</p>}
      </section>

      <section className="panel">
        <h2>Review queue</h2>
        <p>{data.pending} pending {data.pending === 1 ? 'candidate' : 'candidates'}</p>
        {data.candidates.map(candidate => <article key={candidate.doi}>
          <h3><a href={candidate.url} rel="noreferrer">{candidate.title}</a></h3>
          <p>{candidate.doi} · {candidate.status} · {new Date(candidate.retrieved_at).toLocaleDateString()}</p>
          {candidate.reason && <p>{candidate.reason}</p>}
          {candidate.status === 'pending' && <button disabled={busy} onClick={() => { setReview(candidate.doi); setReason(''); }}>Review candidate</button>}
          {review === candidate.doi && <div>
            <p><label>Review reason <textarea value={reason} onChange={event => setReason(event.target.value)} maxLength={500} /></label></p>
            <button disabled={busy || !reason.trim()} onClick={() => run({ action: 'review', doi: candidate.doi, decision: 'accepted', reason })}>Accept as research lead</button>{' '}
            <button disabled={busy || !reason.trim()} onClick={() => run({ action: 'review', doi: candidate.doi, decision: 'dismissed', reason })}>Dismiss</button>
          </div>}
        </article>)}
      </section>

      <section className="panel">
        <h2>Run history</h2>
        {data.runs.length === 0 ? <p>No discovery runs yet.</p> : <ul>{data.runs.map(item => <li key={item.id}>
          {item.topic} · {item.origin} · {new Date(Number(item.slot)).toLocaleDateString()} · {item.result?.status ?? item.status}
          {item.result?.status === 'scanned' && ' · ' + item.result.queued + ' new of ' + item.result.matched + ' found'}
          {['running', 'unwinding'].includes(item.status) && <>{' '}<button disabled={busy} onClick={() => run({ action: 'advance', id: item.id })}>Advance run</button></>}
        </li>)}</ul>}
      </section>
    </>}
  </main>;
}
