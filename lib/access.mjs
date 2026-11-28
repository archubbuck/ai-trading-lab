import {createHash,randomBytes} from 'node:crypto';
import {createAuthenticator} from '@accelerate/identity/authentication';
import {createPostgresIdentityStore,createPostgresSessionStore} from '@accelerate/identity/authentication/postgres';
import {createScopedAuthorization} from '@accelerate/identity/authorization/scoped';
import {createPostgresScopedGrantStore} from '@accelerate/identity/authorization/postgres/scoped';
import {definePermissions} from '@accelerate/identity/authorization';
import {runtimeDb} from './db.mjs';
export const permissions=definePermissions({research:{read:'Read research'},backtests:{run:'Run backtests'},risk:{manage:'Manage risk'},paper:{execute:'Paper execution'},jobs:{advance:'Advance jobs'}});
export const token=()=>randomBytes(32).toString('base64url');
export const hashToken=value=>createHash('sha256').update(value).digest('hex');
export const sessionCookie='__Host-lab-session';
export const bindingCookie='__Host-lab-binding';
export function cookie(req,name){const matches=(req.headers.get('cookie')??'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(name+'='));return matches.length===1?matches[0].slice(name.length+1):null}
export const validToken=t=>typeof t==='string'&&/^[A-Za-z0-9_-]{43}$/.test(t);
export function localDemo(env=process.env){return env.NODE_ENV!=='production'&&!env.VERCEL&&env.LAB_LOCAL_DEMO==='1'}
export function sameOrigin(req,env=process.env){try{return new URL(req.headers.get('origin')).origin===new URL(env.LAB_APP_URL??req.url).origin}catch{return false}}
export async function access(req,permission,{db=runtimeDb(),env=process.env}={}){
 if(!['GET','HEAD','OPTIONS'].includes(req.method)&&!sameOrigin(req,env))return null;
 if(localDemo(env))return ['research.read','backtests.run'].includes(permission)?{id:'local-demo',tenantId:'local-demo',local:true}:null;
 try{
 if(!db||env.VERCEL_ENV==='preview')return null;
 const raw=cookie(req,sessionCookie);if(!validToken(raw))return null;
 const sessionId=hashToken(raw);
 const auth=createAuthenticator({identities:createPostgresIdentityStore(db),sessions:createPostgresSessionStore(db)});
 const context=await auth.authenticate(sessionId);if(!context)return null;
 const membership=(await db.query('SELECT m.tenant_id FROM lab_session_tenants s JOIN lab_memberships m ON m.tenant_id=s.tenant_id AND m.identity_id=$2 AND m.active WHERE s.session_id=$1',[sessionId,context.identity.id])).rows[0];
 if(!membership)return null;
 const subject={id:context.identity.id,tenantId:membership.tenant_id};
 const scoped=createScopedAuthorization({permissions,store:createPostgresScopedGrantStore(db)});
 return await scoped.can({subject,scope:{kind:'tenant',tenantId:subject.tenantId}},permission)?subject:null;
 }catch{return null}
}
export const forbidden=()=>Response.json({error:'Forbidden'},{status:403,headers:{'Cache-Control':'no-store'}});
