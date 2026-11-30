import { access } from '../../lib/access.mjs';
import ReleaseCheck from './release-check.jsx';

export const dynamic='force-dynamic';

export default async function Page() {
  const subject=await access({method:'GET'},'risk.manage');
  if (!subject || subject.local) {
    return <main><h1>Release verification</h1><p>Sign in with Trading Lab Risk Administrator access.</p></main>;
  }
  return <main><h1>Release verification</h1><ReleaseCheck commit={process.env.VERCEL_GIT_COMMIT_SHA}/></main>;
}
