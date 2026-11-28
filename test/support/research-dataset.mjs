export function researchDatasetFixture(length=235){
 const dates=[];
 for(let i=0;dates.length<length;i++){
  const d=new Date(Date.UTC(2023,0,i+2));
  if(![0,6].includes(d.getUTCDay())&&d.toISOString().slice(0,10)!=='2023-07-04')dates.push(d.toISOString().slice(0,10));
 }
 const d=i=>dates[i];
 return {
  version:1,adjustment:'raw',benchmarkAdjustment:'split',benchmarkSymbol:'SPY',
  provenance:{source:'deterministic test fixture',calendar:'deterministic exchange-session fixture',asOf:length===235?'2024-01-01T00:00:00.000Z':dates.at(-1)+'T23:00:00.000Z'},
  sessions:dates.map(date=>({date,open:date+'T14:30:00.000Z',close:date+'T20:00:00.000Z'})),
  benchmark:dates.map((date,i)=>({date,open:100+i*.1,close:100+i*.1})),
  securities:[{
   id:'security-A',listedOn:d(0),delistedOn:null,
   symbols:[{symbol:'OLD',from:d(0),until:d(206),knownOn:d(0),endKnownOn:d(204)},{symbol:'NEW',from:d(206),knownOn:d(204)}],
   membership:[{from:d(200),knownOn:d(203),until:d(212),endKnownOn:d(213)}],
   bars:dates.map((date,i)=>({date,open:i>=205?(100+i)/2:100+i,close:i>=205?(100+i)/2:100+i,volume:100})),
   actions:[{id:'split-1',type:'split',date:d(205),knownOn:d(204),numerator:2,denominator:1},
    {id:'div-1',type:'dividend',date:d(208),knownOn:d(207),payOn:d(216),amount:1.25}]
  }]
 };
}
