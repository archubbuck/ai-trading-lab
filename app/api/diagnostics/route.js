import {access,forbidden} from '../../../lib/access.mjs';
import {runtimeDb} from '../../../lib/db.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(req){
 const headers={'Cache-Control':'no-store'};
 const subject=await access(req,'backtests.run');if(!subject||subject.local)return forbidden();
 try{
 const db=runtimeDb();if(!db)return Response.json({database:'not configured'},{status:503,headers});
 const {migrationStatus}=await import('../../../lib/migrations.mjs');
 const {applied,pending,healthy}=await migrationStatus(db);
 return Response.json({database:'connected',migrations:healthy?'healthy':'unhealthy',applied,pending,alpacaConfigured:Boolean(process.env.ALPACA_API_KEY_ID&&process.env.ALPACA_API_SECRET_KEY),feed:process.env.ALPACA_DATA_FEED??'iex'},{headers,status:healthy?200:503});
 }catch{return Response.json({error:'Database or migration integrity check failed'},{status:503,headers})}
}
