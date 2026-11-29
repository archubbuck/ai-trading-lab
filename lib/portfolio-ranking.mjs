const sectorSymbols=new Set(['XLB','XLC','XLE','XLF','XLI','XLK','XLP','XLRE','XLU','XLV','XLY']);
const trailingReturn=(bars,sessions)=>bars.at(-1).close/bars.at(-sessions-1).close-1;
const compare=(a,b)=>b.score-a.score||a.id.localeCompare(b.id);

export function validateRankedUniverse(strategy,names){
 if(names.length<2)throw Error('Portfolio ranking requires at least two securities');
 if(strategy==='sector-relative-rotation'&&new Set(names).size<2){
  throw Error('Sector rotation requires distinct sector ETF symbols');
 }
 if(strategy==='sector-relative-rotation'&&names.some(name=>!sectorSymbols.has(name))){
  throw Error('Sector rotation requires supported sector ETFs');
 }
}

export function rankPortfolio(spec,eligible,benchmark,maxPositions){
 const {sessions,maximumLeaders,marketMean}=spec.parameters;
 const sector=spec.id==='sector-relative-rotation';
 if(eligible.length<2)return [];
 const marketReturn=sector?trailingReturn(benchmark,sessions):0;
 if(sector){
  const average=benchmark.slice(-marketMean).reduce((sum,bar)=>sum+bar.close,0)/marketMean;
  if(benchmark.at(-1).close<=average)return [];
 }
 return eligible.map(({id,bars})=>{
  const change=trailingReturn(bars,sessions);
  return {id,score:sector?change-Math.max(marketReturn,0):-change};
 }).filter(row=>row.score>0).sort(compare).slice(0,Math.min(maxPositions,maximumLeaders));
}
