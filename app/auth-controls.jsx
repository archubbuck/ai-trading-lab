'use client';
import {useAuth,UserButton} from '@clerk/nextjs';
import {useEffect,useState} from 'react';

export default function AuthControls(){
 const {isSignedIn,isLoaded,sessionId}=useAuth();
 const [access,setAccess]=useState(null);

 useEffect(()=>{
  setAccess(null);
  if(!isLoaded||!isSignedIn)return;
  let request;
  async function check(){
   request?.abort();
   const current=new AbortController();
   request=current;
   try{
    const response=await fetch('/api/auth/session',{cache:'no-store',signal:current.signal});
    if(!response.ok)throw Error('Session check failed');
    const result=await response.json();
    if(!current.signal.aborted){
     setAccess(result.signedIn===true?'allowed':result.identityId?'denied':'unverified');
    }
   }catch{
    if(!current.signal.aborted)setAccess('unverified');
   }
  }
  check();
  window.addEventListener('focus',check);
  return ()=>{
   request?.abort();
   window.removeEventListener('focus',check);
  };
 },[isLoaded,isSignedIn,sessionId]);

 return <nav style={{padding:'12px 20px',display:'flex',gap:12,alignItems:'center'}}>
  {!isLoaded?'Loading…':isSignedIn?<><UserButton/>
   {access==='denied'&&<span>Trading Lab access is unavailable for this account.</span>}
   {access==='unverified'&&<span>Could not verify your Trading Lab session.</span>}
  </>:<a href="/sign-in">Sign in</a>}
 </nav>
}
