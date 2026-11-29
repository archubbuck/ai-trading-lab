'use client';
import {useAuth,UserButton} from '@clerk/nextjs';
import Link from 'next/link';
import {useEffect,useState} from 'react';

const profileAppearance={
 elements:{
  userButtonTrigger:'app-profile-trigger',
  userButtonOuterIdentifier:'app-profile-name',
  userButtonAvatarBox:'app-profile-avatar'
 },
 variables:{
  colorBackground:'#182225',
  colorText:'#e5eceb',
  colorTextSecondary:'#b4c5c1',
  colorPrimary:'#91d9c2',
  colorNeutral:'#e5eceb'
 }
};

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

 if(!isLoaded)return <span className="app-account-label" role="status">Checking session</span>;
 if(!isSignedIn)return <Link className="app-sign-in" href="/sign-in">Sign in</Link>;

 const message=access==='denied'?'Trading Lab access is unavailable for this account.'
  :access==='unverified'?'Could not verify your Trading Lab session.':'';
 return <>
  <UserButton showName appearance={profileAppearance}/>
  {message&&<span className="app-account-notice" role="status">{message}</span>}
 </>;
}
