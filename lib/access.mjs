import {createScopedAuthorization} from '@accelerate/identity/authorization/scoped';
import {createPostgresScopedGrantStore} from '@accelerate/identity/authorization/postgres/scoped';
import {definePermissions} from '@accelerate/identity/authorization';
import {runtimeDb} from './db.mjs';
export const permissions=definePermissions({research:{read:'Read research',review:'Review strategy evidence'},backtests:{run:'Run backtests'},risk:{manage:'Manage risk'},paper:{execute:'Paper execution'},jobs:{advance:'Advance jobs'}});
export function localDemo(env=process.env){return env.NODE_ENV!=='production'&&!env.VERCEL&&env.LAB_LOCAL_DEMO==='1'}
export function sameOrigin(req,env=process.env){
 try{
  const origin=new URL(req.headers.get('origin'));
  const offline=localDemo(env);
  const target=new URL(offline&&!env.LAB_APP_URL?req.url:env.LAB_APP_URL??req.url);
  if(origin.origin===target.origin)return true;
  // Next normalizes loopback hostnames internally in local development.
  const loopback=['localhost','127.0.0.1','[::1]'];
  return !env.LAB_APP_URL&&offline&&origin.protocol===target.protocol&&origin.port===target.port&&
   loopback.includes(origin.hostname)&&loopback.includes(target.hostname);
 }catch{return false}
}
export async function verifiedClerkUser(){
 const {auth,createClerkClient}=await import('@clerk/nextjs/server');
 const {userId,sessionId}=await auth();
 if(!userId||!sessionId)return null;
 // Verify live session status on protected API requests, including revocation.
 const secretKey=process.env.AUTHENTICATION_CLERK_SECRET_KEY??process.env.CLERK_SECRET_KEY;
 if(!secretKey)throw Error('Clerk backend credentials unavailable');
 const client=createClerkClient({secretKey});
 const session=await client.sessions.getSession(sessionId);
 return session.status==='active'&&session.userId===userId?userId:null;
}
export async function access(req,permission,{db=runtimeDb(),env=process.env,verify=verifiedClerkUser,onDenied,onVerified}={}){
 if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!sameOrigin(req,env))return null;
 if(localDemo(env))return ['research.read','backtests.run'].includes(permission)?{id:'local-demo',tenantId:'local-demo',local:true}:null;
 let stage='identity-verification';
 try{
 if(!db||env.VERCEL_ENV==='preview')return null;
 const id=await verify();if(typeof id!=='string'||!/^user_[A-Za-z0-9_-]{1,200}$/.test(id))return null;
 onVerified?.(id);
 stage='tenant-membership';
 const rows=(await db.query('SELECT m.tenant_id FROM lab_memberships m JOIN accelerate_identities i ON i.id=m.identity_id WHERE m.identity_id=$1 AND m.active ORDER BY m.tenant_id LIMIT 2',[id])).rows;
 if(rows.length!==1){onDenied?.('tenant-membership');return null;}
 stage='role-authorization';
 const subject={id,tenantId:rows[0].tenant_id};
 const scoped=createScopedAuthorization({permissions,store:createPostgresScopedGrantStore(db)});
 return await scoped.can({subject,scope:{kind:'tenant',tenantId:subject.tenantId}},permission)?subject:null;
 }catch{return null}
}
export const forbidden=()=>Response.json({error:'Forbidden'},{status:403,headers:{'Cache-Control':'no-store'}});
