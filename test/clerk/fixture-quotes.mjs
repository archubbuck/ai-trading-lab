const fetchUnmocked=globalThis.fetch;

globalThis.fetch=(input,options)=>{
  const url=new URL(typeof input==='string'||input instanceof URL?input:input.url);
  if (!url.hostname.endsWith('.alpaca.markets')) return fetchUnmocked(input,options);
  if (url.origin!=='https://data.alpaca.markets'||url.pathname!=='/v2/stocks/quotes/latest') {
    throw Error('The Clerk fixture runner has no external brokerage or market data access.');
  }
  const symbols=(url.searchParams.get('symbols')??'').split(',');
  if (symbols.some(symbol=>!['SWAAA','SPY'].includes(symbol))) throw Error('Unexpected fixture quote symbol.');
  const stamp=new Date().toISOString();
  return Promise.resolve(Response.json({quotes:Object.fromEntries(symbols.map(symbol=>[symbol,{bp:100,ap:100,t:stamp}]))}));
};
