import { ClerkProvider } from '@clerk/nextjs';
import { localDemo } from '../lib/access.mjs';
import AppHeader from './app-header.jsx';
import AuthControls from './auth-controls.jsx';
import './style.css';

export const metadata = { title: 'Trading Lab', description: 'Learn to trade with practice money' };
export const dynamic = 'force-dynamic';

export default function Layout({ children }) {
  const preview = process.env.VERCEL_ENV === 'preview';
  const key = preview ? undefined : (process.env.NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);
  const content = (
    <>
      <AppHeader offline={localDemo()} account={key ? <AuthControls /> : undefined} />
      <div id="app-content" tabIndex={-1}>{children}</div>
    </>
  );

  return (
    <html lang="en">
      <body>{key ? <ClerkProvider publishableKey={key} signInUrl="/sign-in">{content}</ClerkProvider> : content}</body>
    </html>
  );
}
