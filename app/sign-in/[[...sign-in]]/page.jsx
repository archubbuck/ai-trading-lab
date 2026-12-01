import { SignIn } from '@clerk/nextjs';

export default function Page() {
  if (process.env.VERCEL_ENV === 'preview' && !process.env.CLERK_ENCRYPTION_KEY) return <main><p>Sign-in is unavailable in this preview.</p></main>;
  const key = process.env.NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  return <main>{key ? <SignIn routing="path" path="/sign-in" fallbackRedirectUrl="/backtests" /> : <p>Authentication is not configured.</p>}</main>;
}
