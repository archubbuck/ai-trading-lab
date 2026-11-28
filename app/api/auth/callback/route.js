import {NextResponse} from 'next/server';
import {runtimeDb} from '../../../../lib/db.mjs';
import {oidc,config,issueSession} from '../../../../lib/oidc.mjs';
import {cookie,validToken,bindingCookie,sessionCookie,hashToken} from '../../../../lib/access.mjs';
import {createPostgresSessionStore} from '@accelerate/identity/authentication/postgres';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(req){try{const db=runtimeDb(),binding=cookie(req,bindingCookie);if(!db||!validToken(binding)||process.env.VERCEL_ENV==='preview')throw Error();const cfg=config(),url=new URL(cfg.redirectUri);url.search=new URL(req.url).search;const client=await oidc(db);const {identityId}=await client.complete(url,binding);const old=cookie(req,sessionCookie);if(validToken(old))await createPostgresSessionStore(db).revoke(hashToken(old));const raw=await issueSession(db,identityId);const r=NextResponse.redirect(cfg.app);r.cookies.set(sessionCookie,raw,{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:28800});r.cookies.set(bindingCookie,'',{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:0});r.headers.set('Cache-Control','no-store');return r}catch{return Response.json({error:'Sign-in failed or account not provisioned'},{status:403,headers:{'Cache-Control':'no-store'}})}}
