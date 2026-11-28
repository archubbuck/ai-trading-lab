import { access, forbidden } from '../../../../lib/access.mjs';
import { createPaperBroker } from '../../../../lib/alpaca-paper.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'no-store'};

export async function GET(req) {
  const subject=await access(req,'risk.manage');
  if (!subject || subject.local) return forbidden();
  const enabled=process.env.VERCEL_ENV==='production' && process.env.LAB_EXTERNAL_PAPER_ENABLED==='1';
  if (!enabled) return Response.json({enabled:false,verified:false},{headers});
  try {
    await createPaperBroker().account();
    return Response.json({enabled:true,verified:true},{headers});
  } catch {
    return Response.json({enabled:true,verified:false},{status:503,headers});
  }
}
