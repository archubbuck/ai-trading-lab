import {withMarketLease} from './market-coordination.mjs';

// Alpaca calendar times are America/New_York wall times.
const dateOk=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
const fmt=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function eastern(date,time){if(!/^\d{2}:\d{2}$/.test(time))throw Error('Invalid session time');for(const offset of [4,5]){const t=new Date(Date.parse(date+'T'+time+':00Z')+offset*3600000);if(!Number.isFinite(t.getTime()))continue;const p=Object.fromEntries(fmt.formatToParts(t).map(x=>[x.type,x.value]));if(p.year+'-'+p.month+'-'+p.day===date&&p.hour+':'+p.minute===time)return t.toISOString()}throw Error('Invalid exchange time')}
export function normalizeCalendar(raw,start,end){if(!dateOk(start)||!dateOk(end)||start>end||!Array.isArray(raw)||raw.length>3660)throw Error('Invalid calendar');const seen=new Set();return raw.map(x=>{if(!dateOk(x.date)||x.date<start||x.date>end||seen.has(x.date)||[0,6].includes(new Date(x.date).getUTCDay()))throw Error('Invalid exchange session');seen.add(x.date);const open=eastern(x.date,x.open),close=eastern(x.date,x.close);if(open>=close)throw Error('Invalid session duration');return {date:x.date,open,close}}).sort((a,b)=>a.date.localeCompare(b.date))}
export function coverage(bars,sessions){const expected=new Set(sessions.map(x=>x.date)),actual=new Set(bars.map(x=>x.date));return {expected:expected.size,observed:actual.size,missing:[...expected].filter(x=>!actual.has(x)),unexpected:[...actual].filter(x=>!expected.has(x))}}
export const completedSessions=(sessions,now=new Date())=>sessions.filter(x=>Date.parse(x.close)<=now.getTime());
export async function exchangeCalendar(db,start,end,load){
 if(!dateOk(start)||!dateOk(end)||start>end)throw Error('Invalid calendar range');
 const range=[start,end];
 const cached=async()=>(await db.query(
  "SELECT 1 FROM lab_market_calendar_ranges WHERE start_date<=$1 AND end_date>=$2 AND retrieved_at>now()-interval '7 days' LIMIT 1",range
 )).rows.length>0;
 if(!await cached()){
  await withMarketLease(db,'calendar:'+start+':'+end,async()=>{
   if(await cached())return;
   const sessions=normalizeCalendar(await load(start,end),start,end);
   await db.transaction(async tx=>{
    await tx.query(`
     INSERT INTO lab_market_sessions(session_date,open_at,close_at,source)
     SELECT date,"open","close",'Alpaca calendar'
     FROM jsonb_to_recordset($1::jsonb) AS session(date date,"open" timestamptz,"close" timestamptz)
     ORDER BY date
     ON CONFLICT(session_date) DO UPDATE SET open_at=EXCLUDED.open_at,close_at=EXCLUDED.close_at,retrieved_at=now()
    `,[JSON.stringify(sessions)]);
    await tx.query("INSERT INTO lab_market_calendar_ranges(start_date,end_date) VALUES($1,$2) ON CONFLICT(start_date,end_date) DO UPDATE SET retrieved_at=now()",range);
   });
  });
 }
 const {rows}=await db.query(
  'SELECT session_date::text AS date,open_at AS open,close_at AS close FROM lab_market_sessions WHERE session_date BETWEEN $1 AND $2 ORDER BY session_date',range
 );
 return rows.map(session=>({...session,open:new Date(session.open).toISOString(),close:new Date(session.close).toISOString()}));
}
