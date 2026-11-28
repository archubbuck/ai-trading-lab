import {NextResponse} from 'next/server';
import {runtimeDb} from '../../../../lib/db.mjs';
import {createPostgresSessionStore} from '@accelerate/identity/authentication/postgres';
import {sameOrigin,cookie,validToken,hashToken,sessionCookie} from '../../../../lib/access.mjs';
export async function POST(req){if(!sameOrigin(req))return Response.json({error:'Forbidden'},{status:403});try{const db=runtimeDb(),raw=cookie(req,sessionCookie);if(validToken(raw)){if(!db)throw Error();await createPostgresSessionStore(db).revoke(hashToken(raw))}const r=NextResponse.json({signedOut:true});r.cookies.set(sessionCookie,'',{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:0});r.headers.set('Cache-Control','no-store');return r}catch{return Response.json({error:'Session revocation failed'},{status:503})}}
