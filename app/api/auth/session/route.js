import {access} from '../../../../lib/access.mjs';
import {operationalLogger} from '../../../../lib/operations.mjs';
export const dynamic='force-dynamic';
const logger=operationalLogger();

export async function GET(req){
 const subject=await access(req,'research.read',{
  onDenied:stage=>logger.warn('Application session authorization denied',{stage})
 });
 return Response.json({signedIn:!!subject,local:subject?.local===true},{headers:{'Cache-Control':'no-store'}});
}
