// Immutable strategy definitions, independent of infrastructure.
const specs=[
{id:'momentum',name:'Relative strength momentum',parameters:{relativeSessions:20,averageSessions:50},entry:'20-session excess price return positive and close above 50-session mean',exit:'Close below mean or negative relative return'},
{id:'trend',name:'Trend breakout',parameters:{entrySessions:55,exitSessions:20,averageSessions:200},entry:'Close above prior 55-session high and 200-session mean',exit:'Close below prior 20-session low'},
{id:'reversion',name:'Short-term mean reversion',parameters:{rsiSessions:2,entryRsi:10,exitRsi:70,downDays:3,averageSessions:200,maxHoldingSessions:5},entry:'Three declining closes, RSI(2) below 10 and close above 200-session mean',exit:'RSI(2) above 70 or holding age at least five sessions'},
{id:'benchmark',name:'Matched-allocation buy and hold',parameters:{},entry:'Buy at next executable open after warmup',exit:'No signal-driven exit'}
,
{"id":"sma-cross","name":"Moving average crossover","parameters":{"fast":50,"slow":200},"entry":"50-session mean above 200-session mean","exit":"Fast mean at or below slow mean"},
{"id":"dual-momentum","name":"Dual momentum","parameters":{"sessions":126},"entry":"Positive 126-session return above benchmark return","exit":"Nonpositive absolute or relative return"},
{"id":"roc","name":"Rate of change momentum","parameters":{"sessions":60,"threshold":0.05},"entry":"60-session return above 5%","exit":"60-session return at or below zero"},
{"id":"macd","name":"MACD trend","parameters":{"fast":12,"slow":26,"signal":9},"entry":"MACD above signal and zero","exit":"MACD at or below signal"},
{"id":"donchian","name":"Closing-price Donchian breakout","parameters":{"entry":20,"exit":10},"entry":"Close above prior 20 closes","exit":"Close below prior 10 closes"},
{"id":"bollinger","name":"Bollinger reversion","parameters":{"sessions":20,"deviations":2},"entry":"Close below lower two-standard-deviation band","exit":"Close at or above mean"},
{"id":"rsi-recovery","name":"RSI reversion","parameters":{"sessions":14,"entry":30,"exit":55},"entry":"Simple rolling RSI below 30","exit":"RSI above 55"},
{"id":"regime-trend","name":"Market regime trend","parameters":{"asset":50,"benchmark":200},"entry":"Asset above 50-session mean and benchmark above 200-session mean","exit":"Either condition fails"},
{id:'internal-bar-strength',name:'Internal bar strength',parameters:{entry:0.2,exit:0.8},requiredBars:'ohlc',entry:'Close in the bottom fifth of the completed daily range',exit:'Close in the top fifth of the completed daily range',evidence:[{kind:'implementation',reference:'docs/daily-strategies.md#internal-bar-strength',note:'Daily next-open adaptation'}]},
{id:'relative-spread-reversion',name:'Long-only relative spread reversion',parameters:{sessions:60,entryZ:-2,exitZ:0},entry:'Log price ratio to the reference falls two standard deviations below its prior 60-session mean',exit:'Log price ratio recovers to its prior rolling mean',evidence:[{kind:'implementation',reference:'docs/daily-strategies.md#relative-spread-reversion',note:'Only the target equity can be held'}]},
{id:'cross-sectional-reversal',name:'Cross-sectional short-term reversal',parameters:{sessions:5,maximumLeaders:2},scope:'portfolio',eligibility:'At least two aligned daily equity series with eligible point-in-time candidates',entry:'Rank the largest five-session declines first',exit:'Holding leaves the selected set or its five-session return becomes nonnegative',evidence:[{kind:'implementation',reference:'docs/daily-strategies.md#cross-sectional-reversal',note:'Long-only next-open rebalance'}]},
{id:'sector-relative-rotation',name:'Sector relative-strength rotation',parameters:{sessions:63,marketMean:200,maximumLeaders:3},scope:'portfolio',eligibility:'At least two supported sector ETFs with aligned daily series and a market benchmark',entry:'Rank positive 63-session returns above the benchmark when the benchmark is above its 200-session mean',exit:'Holding leaves the selected set or the regime turns off',evidence:[{kind:'implementation',reference:'docs/daily-strategies.md#sector-relative-strength-rotation',note:'Restricted ETF universe and explicit cash regime'}]},
{id:'filing-profitability',name:'Filing-based profitability',scope:'portfolio',requiredEvidence:'filingFacts',
 parameters:{maxAgeDays:550,minimumProfitability:0.05},eligibility:'Imported point-in-time portfolio with dated USD annual filing facts',
 entry:'Annual net income divided by assets reaches 5%, with one completed session of reporting lag',
 exit:'Latest observable annual profitability drops below 5% or required facts expire',
 evidence:[{kind:'implementation',reference:'docs/point-in-time-strategies.md#filing-based-profitability',note:'Named research rule with imported filing evidence'}]},
{id:'earnings-release-drift',name:'Earnings release drift',scope:'portfolio',requiredEvidence:'earningsReleases',
 parameters:{minimumSurpriseEps:0.05,holdingSessions:5},eligibility:'Imported point-in-time portfolio with timestamped USD earnings and pre-release estimates',
 entry:'First decision close after an earnings beat of at least $0.05 per share',
 exit:'After five completed holding sessions',
 evidence:[{kind:'implementation',reference:'docs/point-in-time-strategies.md#earnings-release-drift',note:'Named research rule with imported release evidence'}]}
];
const freeze=o=>{for(const v of Object.values(o))if(v&&typeof v==='object')freeze(v);return Object.freeze(o)};
export const strategySpecs=freeze(specs.map(s=>({...s,version:'1.0.0',warmupSessions:200,execution:'next-session-open',eligibility:s.eligibility??'daily matched US equity price bars; long-only; simulation only',evidence:s.evidence??[{kind:'implementation',reference:'lib/engine.mjs',note:'Internal rule specification; not independent empirical validation'}]})));
export function strategyVersion(id){const spec=strategySpecs.find(x=>x.id===id);if(!spec)throw Error('Unknown strategy');return spec.version}
export function pinStrategies(ids){return Object.fromEntries([...new Set([...ids,'benchmark'])].map(id=>[id,strategyVersion(id)]))}
export function assertStrategyPins(pins,ids){const expected=pinStrategies(ids);if(!pins||Object.keys(expected).some(id=>pins[id]!==expected[id])||Object.keys(pins).length!==Object.keys(expected).length)throw Error('Strategy implementation version unavailable')}
export function canTransition(from,to){return ({candidate:['validated','rejected','retired'],validated:['approved','rejected','retired'],approved:['retired'],rejected:[],retired:[]}[from]??[]).includes(to)}

export const singleAssetSpecs=freeze(strategySpecs.filter(spec=>spec.scope!=='portfolio'));
