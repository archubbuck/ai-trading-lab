'use client';

import { useState } from 'react';
import { inspectReleaseProbe, paperAccountProbe, signedReleaseProbes } from '../../lib/release-probes.mjs';

const labels={
  session:'Application session',health:'Database and migrations',release:'Release configuration',
  'market-status':'Market status','market-watch':'Market watch',
  'daily-reports':'Daily reports','paper-books':'Portfolios','paper-account':'Alpaca paper account'
};

export default function ReleaseCheck({commit}) {
  const [results,setResults]=useState([]);
  const [running,setRunning]=useState(false);
  const [includePaper,setIncludePaper]=useState(false);

  async function run() {
    setRunning(true);
    setResults([]);
    const probes=includePaper?[...signedReleaseProbes,paperAccountProbe]:signedReleaseProbes;
    try {
      const results=await Promise.all(probes.map(probe=>inspectReleaseProbe(probe,path=>
        fetch(path,{credentials:'same-origin',redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(15000)}))));
      setResults(results);
    } finally {
      setRunning(false);
    }
  }

  return <section className="panel">
    {commit&&<p>Deployment commit <code>{commit}</code></p>}
    <label style={{display:'flex',alignItems:'center',gap:8,marginBottom:12}}>
      <input type="checkbox" style={{width:'auto',margin:0}} checked={includePaper}
        disabled={running} onChange={event=>setIncludePaper(event.target.checked)}/>
      Include read-only Alpaca paper account verification
    </label>
    <button type="button" disabled={running} onClick={run}>{running?'Checking…':'Run signed-in checks'}</button>
    {results.length>0&&<>
      <p role="status">{results.filter(check=>check.passed).length} of {results.length} checks passed.</p>
      <div className="scroll"><table>
        <thead><tr><th scope="col">Check</th><th scope="col">HTTP status</th><th scope="col">Result</th></tr></thead>
        <tbody>{results.map(check=><tr key={check.name}>
          <th scope="row">{labels[check.name]}</th><td>{check.status??'Unavailable'}</td>
          <td>{check.passed?'Passed':'Failed'}</td>
        </tr>)}</tbody>
      </table></div>
    </>}
  </section>;
}
