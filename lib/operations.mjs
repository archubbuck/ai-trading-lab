import {randomUUID} from 'node:crypto';
import {createLogger} from '@accelerate/observability/logging';
import {createHealthRegistry} from '@accelerate/observability/health';
import {createPostgresAuditStore} from '@accelerate/identity/audit/postgres';
import {planMigrations} from '@accelerate/data/migrations';
import {manifest} from './migrations.mjs';
import {runtimeDb} from './db.mjs';
const actions=new Set(['backtest.run','batch.run','portfolio.run','research.submit','research.advance','research.cancel','research.tick','market.sync']);
export function operationalFlags(env=process.env){return {researchCron:env.VERCEL_ENV==='production'&&env.LAB_RESEARCH_CRON_ENABLED==='1',paperExecution:false,aiInference:false}}
export function operationalLogger(transports){return createLogger({service:'ai-trading-lab',environment:process.env.VERCEL_ENV??'local',level:'info',...(transports?{transports}:{}),redact:['database_url','database_url_unpooled','clerk_secret_key','authentication_clerk_secret_key','alpaca_api_key_id','alpaca_api_secret_key','cron_secret','headers','payload','stack','cause']})}
const logger=operationalLogger();
export async function auditOperation({db=runtimeDb(),subject,action,resourceId,outcome,requestId=randomUUID(),durationMs=0}){
 if(!actions.has(action)||!['success','failure'].includes(outcome))throw Error('Invalid operational audit event');
 const id=/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)?requestId:randomUUID();
 const safeResource=typeof resourceId==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(resourceId)?resourceId:undefined;
 const metadata={requestId:id,durationMs:Math.max(0,Math.round(Number.isFinite(durationMs)?durationMs:0))};
 if(subject?.tenantId)metadata.tenantId=subject.tenantId;
 const event={id:randomUUID(),occurredAt:new Date(),actorId:subject?.id,action,resource:'research',resourceId:safeResource,outcome,metadata};
 if(db&&!subject?.local)await createPostgresAuditStore(db).append(event);
 logger[outcome==='success'?'info':'warn']('Research operation',{action,outcome,requestId:id,durationMs:metadata.durationMs});
 return id;
}
export async function healthReport(db=runtimeDb(),env=process.env){
 const registry=createHealthRegistry({timeoutMs:5000});
 registry.register('database',async()=>{if(!db)return {status:'unhealthy'};try{await db.query('SELECT 1');return {status:'healthy'}}catch{return {status:'unhealthy'}}});
 registry.register('migrations',async()=>{if(!db)return {status:'unhealthy'};try{const r=await db.query('SELECT id,checksum FROM accelerate_migrations ORDER BY id');const pending=await planMigrations(manifest,r.rows);return {status:pending.length?'unhealthy':'healthy'}}catch{return {status:'unhealthy'}}});
 registry.register('authentication',()=>({status:((env.AUTHENTICATION_CLERK_SECRET_KEY||env.CLERK_SECRET_KEY)&&(env.NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY||env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY))?'healthy':'degraded'}));
 registry.register('marketData',()=>({status:env.ALPACA_API_KEY_ID&&env.ALPACA_API_SECRET_KEY?'healthy':'degraded'}));
 const result=await registry.run();
 return {status:result.status,checks:Object.fromEntries(Object.entries(result.checks).map(([name,c])=>[name,{status:c.status}])),flags:operationalFlags(env)};
}
export async function audited(action,subject,operation,{db=runtimeDb()}={}){
 const requestId=randomUUID(),start=performance.now();
 if(!subject?.local&&!db)return Response.json({error:'Audit storage unavailable',requestId},{status:503,headers:{'Cache-Control':'no-store','X-Request-Id':requestId}});
 let response;
 try{response=await operation();}catch{response=Response.json({error:'Research operation failed'},{status:503});}
 try{await auditOperation({db,subject,action,outcome:response.ok?'success':'failure',requestId,durationMs:performance.now()-start});}
 catch{logger.error('Audit persistence failed',{action,requestId});return Response.json({error:'Audit storage unavailable; operation outcome may already be committed',requestId},{status:503,headers:{'Cache-Control':'no-store','X-Request-Id':requestId}});}
 response.headers.set('X-Request-Id',requestId);
 response.headers.set('Cache-Control','no-store');
 return response;
}
