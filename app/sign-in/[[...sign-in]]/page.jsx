import {SignIn} from '@clerk/nextjs';
export const dynamic='force-dynamic';
export default function Page(){const key=process.env.NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY??process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;return <main>{key?<SignIn routing="path" path="/sign-in" fallbackRedirectUrl="/backtests"/>:<p>Authentication is not configured.</p>}</main>}
