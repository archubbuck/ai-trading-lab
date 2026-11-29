'use client';

import { useEffect,useState } from 'react';

const route='/api/paper-broker-reconciliation';
const reasons={
  BROKER_ACCOUNT_MISMATCH:'The snapshot belongs to a different account.',
  BROKER_CURRENCY_UNSUPPORTED:'The account currency is unsupported.',
  BROKER_CASH_UNSUPPORTED:'The broker cash precision or balance is unsupported.',
  CASH_MISMATCH:'Cash differs from the local ledger.',
  BROKER_HOLDINGS_UNSUPPORTED:'The broker reported unsupported holdings.',
  POSITIONS_MISMATCH:'Position quantities differ from the local ledger.',
  BROKER_OPEN_ORDERS_UNRECONCILED:'The broker reports open orders.',
  LOCAL_LEDGER_MISMATCH:'The local ledger failed its own reconciliation.',
  BROKER_SNAPSHOT_UNAVAILABLE:'The broker snapshot could not be verified.'
};
const statuses={matched:'Matched',drift:'Review required',unavailable:'Unavailable'};

async function request(url,options) {
  const response=await fetch(url,{cache:'no-store',...options});
  const data=await response.json();
  if (!response.ok) throw Error(data.error??'Paper broker reconciliation is unavailable.');
  return data;
}

export default function BrokerReconciliation({bookId,onChecked}) {
  const [data,setData]=useState(null);
  const [error,setError]=useState('');
  const [orderId,setOrderId]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);

  useEffect(()=>{
    const controller=new AbortController();
    request(route+'?bookId='+encodeURIComponent(bookId),{signal:controller.signal})
      .then(setData).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
    return ()=>controller.abort();
  },[bookId]);

  async function check(action='reconcile') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const {result}=await request(route,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({bookId,action,orderId,requestId:crypto.randomUUID()})});
      if (action==='reconcile') setData(previous=>({...previous,latest:result}));
      if (action==='link') setNotice('Verified broker order linked.');
      if (action==='fills') setNotice(result.posted+' new broker fills recorded.');
      await onChecked();
    } catch(error) { setError(error.message); }
    finally { setBusy(false); }
  }

  if (!data?.mapped && !error) return null;
  return <section className="panel">
    <h2>Paper broker reconciliation</h2>
    {error&&<p role="alert">{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {data?.latest&&<>
      <p>{statuses[data.latest.status]} · {new Date(data.latest.checkedAt).toLocaleString()}</p>
      {data.latest.reasons.length>0&&<ul>{data.latest.reasons.map(code=><li key={code}>{reasons[code]??code}</li>)}</ul>}
    </>}
    {data?.mapped&&(data.enabled
      ? <>
          <button disabled={busy} onClick={()=>check()}>{busy?'Checking…':'Check broker balances'}</button>
          <p><label>Internal order ID <input value={orderId} maxLength={96} onChange={event=>setOrderId(event.target.value)}/></label></p>
          <button disabled={busy||!orderId} onClick={()=>check('link')}>Link approved broker order</button>{' '}
          <button disabled={busy||!orderId} onClick={()=>check('fills')}>Record broker fills</button>
        </>
      : <p>Read-only broker access is disabled for this deployment.</p>)}
  </section>;
}
