'use client';
import {useEffect,useState} from 'react';
export default function AuthControls(){const [state,S]=useState(null);useEffect(()=>{fetch('/api/auth/session').then(r=>r.json()).then(S).catch(()=>S({signedIn:false}))},[]);async function logout(){const r=await fetch('/api/auth/logout',{method:'POST'});if(r.ok)location.reload()}return <nav style={{padding:'12px 20px'}}>{state?.signedIn?state.local?'Local demo':<button onClick={logout}>Sign out</button>:<a href="/api/auth/login">Sign in</a>}</nav>}
