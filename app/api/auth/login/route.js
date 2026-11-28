import {NextResponse} from 'next/server';
import {runtimeDb} from '../../../../lib/db.mjs';
import {oidc} from '../../../../lib/oidc.mjs';
import {token,bindingCookie} from '../../../../lib/access.mjs';
export const runtime='nodejs';export const dynamic='force-dynamic';
export async function GET(){try{if(process.env.VERCEL_ENV==='preview')throw Error();const db=runtimeDb();if(!db)throw Error();const binding=token(),client=await oidc(db),url=await client.begin(binding);const r=NextResponse.redirect(url);r.cookies.set(bindingCookie,binding,{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:300});r.headers.set('Cache-Control','no-store');return r}catch{return Response.json({error:'Sign-in unavailable'},{status:503,headers:{'Cache-Control':'no-store'}})}}
