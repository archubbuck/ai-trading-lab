import {clerkMiddleware} from '@clerk/nextjs/server';
import {NextResponse} from 'next/server';
const publishableKey=process.env.NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY??process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
const secretKey=process.env.AUTHENTICATION_CLERK_SECRET_KEY??process.env.CLERK_SECRET_KEY;
export default function middleware(req,event){
 if(['/api/cron/market','/api/cron/research'].includes(req.nextUrl.pathname))return NextResponse.next();
 if((process.env.VERCEL_ENV==='preview'&&!process.env.CLERK_ENCRYPTION_KEY)||!publishableKey||!secretKey)return NextResponse.next();
 return clerkMiddleware({publishableKey,secretKey})(req,event);
}
export const config={matcher:['/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ico|woff2?)).*)','/(api)(.*)']};
