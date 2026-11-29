const keys=['filingFacts','earningsReleases'];
const timestamp=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&
 new Date(value).toISOString()===value;
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&timestamp(value+'T00:00:00.000Z');
const reference=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value);
const finite=value=>Number.isFinite(value)&&Math.abs(value)<=1e15;

export function normalizePointInTimeInputs(input,asOf){
 const result={};
 for(const key of keys){
  const records=input[key];
  if(records===undefined)continue;
  if(!Array.isArray(records)||records.length>500)throw Error('Invalid point-in-time evidence');
  const seen=new Set(),instants=new Set();
  result[key]=records.map(row=>{
   const {sourceRef,availableAt}=row??{};
   if(!reference(sourceRef)||seen.has(sourceRef)||!timestamp(availableAt)||availableAt>asOf)throw Error('Invalid point-in-time evidence');
   seen.add(sourceRef);
   if(key==='filingFacts'){
    const {periodEnd,periodKind,netIncomeUsd,totalAssetsUsd}=row;
    const instant=periodEnd+'@'+availableAt;
    if(periodKind!=='annual'||!date(periodEnd)||periodEnd>availableAt.slice(0,10)||instants.has(instant)||
       !finite(netIncomeUsd)||!finite(totalAssetsUsd)||totalAssetsUsd<=0)throw Error('Invalid filing facts');
    instants.add(instant);
    return {sourceRef,availableAt,periodEnd,periodKind,netIncomeUsd,totalAssetsUsd};
   }
   const {estimateAt,estimatedEpsUsd,actualEpsUsd}=row;
   if(!timestamp(estimateAt)||estimateAt>=availableAt||instants.has(availableAt)||
      !finite(estimatedEpsUsd)||!finite(actualEpsUsd)||Math.max(Math.abs(estimatedEpsUsd),Math.abs(actualEpsUsd))>10000)throw Error('Invalid earnings release evidence');
   instants.add(availableAt);
   return {sourceRef,availableAt,estimateAt,estimatedEpsUsd,actualEpsUsd};
  }).sort((a,b)=>a.availableAt.localeCompare(b.availableAt)||a.sourceRef.localeCompare(b.sourceRef));
 }
 return result;
}

export function filingProfitability(facts,knownAt,maxAgeDays){
 const cutoff=Date.parse(knownAt)-maxAgeDays*86400000;
 let latest;
 for(const fact of facts){
  if(fact.availableAt>knownAt)break;
  if(Date.parse(fact.periodEnd)<cutoff)continue;
  if(!latest||fact.periodEnd>=latest.periodEnd)latest=fact;
 }
 return latest?{score:latest.netIncomeUsd/latest.totalAssetsUsd,sourceRef:latest.sourceRef}:null;
}

export function earningsSurprise(releases,previousClose,currentClose){
 const release=releases.findLast(row=>row.availableAt>previousClose&&row.availableAt<=currentClose);
 return release?{score:release.actualEpsUsd-release.estimatedEpsUsd,sourceRef:release.sourceRef}:null;
}
