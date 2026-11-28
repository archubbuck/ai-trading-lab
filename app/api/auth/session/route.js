import {access} from '../../../../lib/access.mjs';
export const dynamic='force-dynamic';
export async function GET(req){const subject=await access(req,'research.read');return Response.json({signedIn:!!subject,local:subject?.local===true},{headers:{'Cache-Control':'no-store'}})}
