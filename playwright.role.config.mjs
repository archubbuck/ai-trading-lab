import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';
import { baseURL, settings } from './test/clerk/settings.mjs';

const {databaseURL,publishableKey,secretKey}=settings();
process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=publishableKey;
process.env.CLERK_SECRET_KEY=secretKey;

export default defineConfig({
  testDir:'./test/clerk',
  globalSetup:'./test/clerk/seed.mjs',
  workers:1,
  use:{baseURL,trace:'off',screenshot:'off',video:'off'},
  webServer:{
    command:'npm run dev -- --hostname localhost --port 3217',
    // Check the listening port before the browser handles Clerk's development redirect.
    port:3217,reuseExistingServer:false,
    env:{
      DATABASE_URL:databaseURL,LAB_APP_URL:baseURL,LAB_LOCAL_DEMO:'0',
      NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY:publishableKey,
      AUTHENTICATION_CLERK_SECRET_KEY:secretKey,
      CLERK_ENCRYPTION_KEY:randomBytes(32).toString('hex'),
      NODE_OPTIONS:[process.env.NODE_OPTIONS,`--import="${fileURLToPath(new URL('./test/clerk/fixture-quotes.mjs',import.meta.url))}"`].filter(Boolean).join(' '),
      ALPACA_API_KEY_ID:'fixture-only',ALPACA_API_SECRET_KEY:'fixture-only',LAB_EXTERNAL_PAPER_ENABLED:'0'
    }
  }
});
