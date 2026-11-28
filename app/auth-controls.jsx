'use client';
import {useAuth,UserButton} from '@clerk/nextjs';
import {useEffect,useState} from 'react';
export default function AuthControls(){
 const {isSignedIn,isLoaded}=useAuth();const [allowed,A]=useState(null);
 useEffect(()=>{if(isSignedIn)fetch('/api/auth/session',{cache:'no-store'}).then(r=>r.json()).then(x=>A(x.signedIn)).catch(()=>A(false));else A(null)},[isSignedIn]);
 return <nav style={{padding:'12px 20px',display:'flex',gap:12,alignItems:'center'}}>{!isLoaded?'Loading…':isSignedIn?<><UserButton/>{allowed===false&&<span>Account awaiting administrator approval.</span>}</>:<a href="/sign-in">Sign in</a>}</nav>
}
