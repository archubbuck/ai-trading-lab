import {createOidcClient} from '@accelerate/identity/authentication/oidc';
import {createPostgresAuthorizationTransactionStore,createPostgresExternalIdentityLinks} from '@accelerate/identity/authentication/postgres/external';
import {createPostgresSessionStore} from '@accelerate/identity/authentication/postgres';
import {hashToken,token} from './access.mjs';
export function config(env=process.env){
 const {LAB_APP_URL,LAB_OIDC_ISSUER,LAB_OIDC_CLIENT_ID,LAB_OIDC_CLIENT_SECRET}=env;
 if(!LAB_APP_URL||!LAB_OIDC_ISSUER||!LAB_OIDC_CLIENT_ID||!LAB_OIDC_CLIENT_SECRET)throw Error('OIDC not configured');
 const app=new URL(LAB_APP_URL);if(app.protocol!=='https:'||app.pathname!=='/'||app.search||app.hash||app.username||app.password)throw Error('Invalid app origin');
 return {app,issuer:new URL(LAB_OIDC_ISSUER),clientId:LAB_OIDC_CLIENT_ID,clientMetadata:LAB_OIDC_CLIENT_SECRET,redirectUri:new URL('/api/auth/callback',app)};
}
export async function oidc(db){
 const {app,...options}=config();
 const transactions=createPostgresAuthorizationTransactionStore(db);
 await transactions.pruneExpired(Date.now());
 const links=createPostgresExternalIdentityLinks(db);
 return createOidcClient({...options,scopes:['openid','email','profile'],transactions,identities:{async resolveIdentity(profile){
 // Pre-provisioned issuer+subject only. No email-based account linking or automatic grants.
 const id=await links.find(profile.issuer,profile.subject);if(!id)throw Error('Identity not provisioned');return id;
 }}});
}
export async function issueSession(db,id){
 const rows=(await db.query('SELECT tenant_id FROM lab_memberships WHERE identity_id=$1 AND active ORDER BY tenant_id LIMIT 2',[id])).rows;
 if(rows.length!==1)throw Error('Exactly one active tenant required');
 const raw=token(),sessionId=hashToken(raw),createdAt=new Date(),expiresAt=new Date(createdAt.getTime()+8*3600000);
 await db.transaction(async tx=>{
 await createPostgresSessionStore(tx).put({id:sessionId,identityId:id,createdAt,expiresAt});
 await tx.query('INSERT INTO lab_session_tenants(session_id,tenant_id) VALUES($1,$2)',[sessionId,rows[0].tenant_id]);
 });
 return raw;
}
