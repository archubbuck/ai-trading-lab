import {access} from '../../../../lib/access.mjs';
import {operationalLogger} from '../../../../lib/operations.mjs';
export const dynamic='force-dynamic';
const logger=operationalLogger();

export async function GET(req){
 let identityId;
 const subject=await access(req,'research.read',{
  onVerified:id=>{identityId=id;},
  onDenied:stage=>logger.warn('Application session authorization denied',{stage})
 });
 return Response.json({signedIn:!!subject,local:subject?.local===true,...(identityId&&!subject?{identityId}:{})},{headers:{'Cache-Control':'no-store'}});
}
