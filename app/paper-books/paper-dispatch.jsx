'use client';

import { useEffect,useState } from 'react';

const route='/api/paper-dispatch';

async function request(params,action) {
  const url=action?route:route+'?'+new URLSearchParams(params);
  const response=await fetch(url,{
    cache:'no-store',...(action&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...params,action})})
  });
  const data=await response.json();
  if(!response.ok)throw Error(data.reason??data.error??'Paper dispatch unavailable.');
  return data;
}

export default function PaperDispatch({bookId,orders,capabilities,onChecked}) {
  const [data,setData]=useState(null);
  const [orderId,setOrderId]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  useEffect(()=>{
    let current=true;
    request({bookId,...(orderId&&{orderId})}).then(result=>{if(current)setData(result);})
      .catch(error=>{if(current)setError(error.message);});
    return ()=>{current=false;};
  },[bookId,orderId]);

  async function act(action) {
    setBusy(true);setError('');setNotice('');
    try {
      await request({bookId,...(action!=='arm'&&{orderId})},action);
      setData(await request({bookId,...(orderId&&{orderId})}));
      setNotice(action==='cancel'?'Cancellation result recorded.':'Paper operation recorded.');
      await onChecked();
    } catch(error){setError(error.message);}
    finally{setBusy(false);}
  }
  if (!data?.enabled || !data.mapped) return null;
  const selected=orders.find(order=>order.id===orderId);
  return <section className="panel">
    <h2>Paper broker order workflow</h2>
    {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {capabilities.canManage&&<button disabled={busy} onClick={()=>act('arm')}>Arm paper dispatch</button>}
    <p><label>Order <select value={orderId} disabled={busy} onChange={event=>{setOrderId(event.target.value);setData({...data,dispatch:null});}}>
      <option value="">Select an approved order</option>
      {orders.filter(order=>order.state==='approved').map(order=><option key={order.id} value={order.id}>{order.payload?.symbol} · {order.id}</option>)}
    </select></label></p>
    {capabilities.canPropose&&selected&&!data.dispatch&&<button disabled={busy} onClick={()=>act('queue')}>Queue approved paper order</button>}
    {data.dispatch&&<>
      <p>{data.dispatch.result?.status??data.dispatch.submission?.status??data.dispatch.status}
        {data.dispatch.result?.reason&&' · '+data.dispatch.result.reason}</p>
      {capabilities.canPropose&&data.dispatch.status==='running'&&<button disabled={busy} onClick={()=>act('advance')}>Advance workflow</button>}{' '}
      {capabilities.canManage&&!data.dispatch.settled&&data.dispatch.submission?.poll&&<button disabled={busy} onClick={()=>act('cancel')}>Request broker cancellation</button>}
    </>}
  </section>;
}
