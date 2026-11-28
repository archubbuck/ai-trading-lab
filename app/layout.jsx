import {ClerkProvider} from '@clerk/nextjs';
import AuthControls from './auth-controls.jsx';
import './style.css';
export const metadata={title:'Trading Lab',description:'Reproducible strategy research and simulation'};
export const dynamic='force-dynamic';
export default function Layout({children}){
 const key=process.env.NEXT_PUBLIC_AUTHENTICATION_CLERK_PUBLISHABLE_KEY??process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
 const body=key?<ClerkProvider publishableKey={key} signInUrl="/sign-in"><AuthControls/>{children}</ClerkProvider>:<><nav style={{padding:'12px 20px'}}>Authentication unavailable or offline development</nav>{children}</>;
 return <html lang="en"><body>{body}</body></html>;
}
