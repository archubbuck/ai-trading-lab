import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(req){
 const subject=await access(req,'research.read');if(!subject)return forbidden();
 if(subject.local)return Response.json({watch:[],provider:null,latestSession:null,enabled:false,local:true},{headers:{'Cache-Control':'no-store'}});
 try{
 const db=runtimeDb();if(!db)throw Error('Database required');
 const watch=(await db.query("SELECT w.symbol,w.enabled,w.last_session::text AS last_session,w.last_attempt,w.last_success,w.status,w.last_error,(SELECT count(*)::int FROM lab_daily_bars b WHERE b.symbol=w.symbol AND b.feed='iex' AND b.adjustment='split') AS observations FROM lab_market_watch w ORDER BY w.symbol LIMIT 100")).rows;
 const latestSession=(await db.query("SELECT max(session_date)::text AS date FROM lab_market_sessions WHERE close_at<=now()")).rows[0]?.date??null;
 const provider=(await db.query("SELECT failures,open_until,open_until>now() AS blocked FROM lab_provider_health WHERE provider='alpaca'")).rows[0]??null;
 return Response.json({watch,provider,latestSession,enabled:process.env.VERCEL_ENV==='production'&&process.env.LAB_MARKET_CRON_ENABLED==='1',local:false},{headers:{'Cache-Control':'no-store'}});
 }catch{return Response.json({error:'Market status unavailable'},{status:503,headers:{'Cache-Control':'no-store'}})}
}
