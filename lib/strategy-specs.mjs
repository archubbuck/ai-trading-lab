// Immutable strategy definitions, independent of infrastructure.
const specs=[
{id:'momentum',name:'Relative strength momentum',parameters:{relativeSessions:20,averageSessions:50},entry:'20-session excess price return positive and close above 50-session mean',exit:'Close below mean or negative relative return'},
{id:'trend',name:'Trend breakout',parameters:{entrySessions:55,exitSessions:20,averageSessions:200},entry:'Close above prior 55-session high and 200-session mean',exit:'Close below prior 20-session low'},
{id:'reversion',name:'Short-term mean reversion',parameters:{rsiSessions:2,entryRsi:10,exitRsi:70,downDays:3,averageSessions:200,maxHoldingSessions:5},entry:'Three declining closes, RSI(2) below 10 and close above 200-session mean',exit:'RSI(2) above 70 or holding age at least five sessions'},
{id:'benchmark',name:'Matched-allocation buy and hold',parameters:{},entry:'Buy at next executable open after warmup',exit:'No signal-driven exit'}
];
const freeze=o=>{for(const v of Object.values(o))if(v&&typeof v==='object')freeze(v);return Object.freeze(o)};
export const strategySpecs=freeze(specs.map(s=>({...s,version:'1.0.0',warmupSessions:200,execution:'next-session-open',eligibility:'daily matched US equity price bars; long-only; simulation only',evidence:[{kind:'implementation',reference:'lib/engine.mjs',note:'Internal rule specification; not independent empirical validation'}]})));
export function strategyVersion(id){const spec=strategySpecs.find(x=>x.id===id);if(!spec)throw Error('Unknown strategy');return spec.version}
export function pinStrategies(ids){return Object.fromEntries([...new Set([...ids,'benchmark'])].map(id=>[id,strategyVersion(id)]))}
export function assertStrategyPins(pins,ids){const expected=pinStrategies(ids);if(!pins||Object.keys(expected).some(id=>pins[id]!==expected[id])||Object.keys(pins).length!==Object.keys(expected).length)throw Error('Strategy implementation version unavailable')}
export function canTransition(from,to){return ({candidate:['validated','rejected','retired'],validated:['approved','rejected','retired'],approved:['retired'],rejected:[],retired:[]}[from]??[]).includes(to)}
