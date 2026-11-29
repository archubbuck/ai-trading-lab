import { access, forbidden } from '../../../../lib/access.mjs';
import { createPaperBroker, PaperAccountError, resolvePaperAccountId } from '../../../../lib/alpaca-paper.mjs';

export const runtime='nodejs';
export const dynamic='force-dynamic';
const headers={'Cache-Control':'no-store'};

export async function GET(req) {
  const subject=await access(req,'risk.manage');
  if (!subject || subject.local) return forbidden();
  const enabled=process.env.VERCEL_ENV==='production' && process.env.LAB_EXTERNAL_PAPER_ENABLED==='1';
  if (!enabled) return Response.json({enabled:false,verified:false},{headers});
  try {
    if (new URL(req.url).searchParams.get('resolveAccountId')==='1') {
      const accountId=await resolvePaperAccountId();
      return Response.json({enabled:true,accountId},{headers});
    }
    await createPaperBroker().account();
    return Response.json({enabled:true,verified:true},{headers});
  } catch (error) {
    const reason=error instanceof PaperAccountError?error.code:'PAPER_CHECK_FAILED';
    if (reason==='PAPER_CREDENTIALS_REJECTED') {
      const keyId=process.env.ALPACA_API_KEY_ID;
      const keyIdSuffix=typeof keyId==='string' && /^[A-Za-z0-9]{8,128}$/.test(keyId)?keyId.slice(-4):null;
      return Response.json({enabled:true,verified:false,reason,broker:error.broker,keyIdSuffix},{status:503,headers});
    }
    return Response.json({enabled:true,verified:false,reason},{status:503,headers});
  }
}
