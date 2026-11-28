// Provider-neutral daily bar request validation and Alpaca response normalization.
export function normalizeQuery(input, now = new Date()) {
  const symbol = (v) => {
    if (typeof v !== 'string' || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(v.trim().toUpperCase())) throw new Error('Invalid stock symbol');
    return v.trim().toUpperCase();
  };
  const day = v => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString().slice(0,10)!==v) throw new Error('Invalid date');
    return v;
  };
  const start=day(input.start), end=day(input.end);
  const yesterday=new Date(now.getTime()-86400000).toISOString().slice(0,10);
  if(start<'2016-01-01'||end>yesterday||start>=end||(Date.parse(end)-Date.parse(start))/86400000>3653) throw new Error('Select a historical interval of up to 10 years, from 2016 through yesterday.');
  return {symbol:symbol(input.symbol),benchmark:symbol(input.benchmarkSymbol??'SPY'),start,end};
}
export function normalizeBars(raw, query) {
  if(!Array.isArray(raw)) throw new Error('Invalid market data response');
  const seen=new Set();
  const bars=raw.map(b=>{
    if(typeof b?.t!=='string'||!Number.isFinite(Date.parse(b.t)))throw new Error('Invalid market timestamp');
    const date=new Date(b.t).toISOString().slice(0,10);
    if(date<query.start||date>query.end||seen.has(date)||![b.o,b.h,b.l,b.c].every(n=>Number.isFinite(n)&&n>0&&n<=1e6)||b.h<Math.max(b.o,b.c,b.l)||b.l>Math.min(b.o,b.c,b.h)||!Number.isSafeInteger(b.v)||b.v<0)throw new Error('Invalid or duplicate market observation');
    seen.add(date);return {date,open:b.o,high:b.h,low:b.l,close:b.c,volume:b.v};
  });
  return bars.sort((a,b)=>a.date.localeCompare(b.date));
}
export function alignBars(stock, benchmark) {
  // Do not silently drop a missing session: doing so would change strategy timing.
  if(stock.length!==benchmark.length||stock.some((b,i)=>b.date!==benchmark[i]?.date))throw new Error('Stock and benchmark sessions differ. Select another interval or symbol; missing sessions are not filled.');
  if(stock.length<202||stock.length>5000)throw new Error('Historical range must contain 202–5000 matching daily bars (including 200 warmup bars).');
  return {bars:stock,benchmark};
}
export async function fetchHistorical(query, send, {feed='iex', signal, incremental=false}={}) {
  const symbols=[...new Set([query.symbol,query.benchmark])];
  const collected=Object.fromEntries(symbols.map(s=>[s,[]]));
  const tokens=new Set();
  let page;
  for(let i=0;i<16;i++){
    const nextDay=new Date(Date.parse(query.end)+86400000).toISOString().slice(0,10);
    const params=new URLSearchParams({symbols:symbols.join(','),timeframe:'1Day',start:query.start+'T00:00:00Z',end:nextDay+'T00:00:00Z',limit:'1000',adjustment:'split',feed,sort:'asc'});
    if(page)params.set('page_token',page);
    const data=await send('/v2/stocks/bars?'+params.toString(),signal);
    if(!data||typeof data.bars!=='object'||data.bars===null)throw new Error('Unexpected Alpaca response');
    for(const s of symbols){const list=data.bars[s]??[];if(!Array.isArray(list))throw new Error('Invalid market data response');collected[s].push(...list);if(collected[s].length>5000)throw new Error('Dataset exceeds maximum observations');}
    page=data.next_page_token;
    if(page===null||page===undefined||page===''){
      const bars=normalizeBars(collected[query.symbol],query),benchmark=normalizeBars(collected[query.benchmark],query);
      return {...(incremental?{bars,benchmark}:alignBars(bars,benchmark)),source:'Alpaca',feed,adjustment:'split',symbol:query.symbol,benchmarkSymbol:query.benchmark,requestedStart:query.start,requestedEnd:query.end};
    }
    if(typeof page!=='string'||page.length>2048||tokens.has(page))throw new Error('Invalid pagination token');
    tokens.add(page);
  }
  throw new Error('Historical data pagination limit exceeded');
}
