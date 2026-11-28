import pg from 'pg';
import {createPostgresDatabase} from '@accelerate/data/postgres';
let runtime;
export function runtimeDb(){
  // Preview and local execution must never silently connect to production storage.
  if(process.env.VERCEL_ENV==='preview'||(process.env.VERCEL&&process.env.VERCEL_ENV!=='production'))return null;
  if(!process.env.VERCEL&&process.env.LAB_LOCAL_DEMO==='1')return null;
  if(!process.env.DATABASE_URL)return null;
  if(!runtime)runtime=createPostgresDatabase(new pg.Pool({connectionString:process.env.DATABASE_URL,max:3,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:10000}));
  return runtime;
}
export function migrationDb(env=process.env){
  if(env.VERCEL||env.VERCEL_ENV==='preview')throw Error('Run migrations from an operator environment.');
  const connectionString=env.DATABASE_URL_UNPOOLED;
  if(!connectionString)throw Error('Direct migration connection is required.');
  const direct=postgresUrl(connectionString);
  if(direct.hostname.split('.')[0].endsWith('-pooler'))throw Error('Direct migration connection is required.');
  if(env.DATABASE_URL&&postgresUrl(env.DATABASE_URL).username===direct.username){
    throw Error('Use a migration role distinct from the runtime role.');
  }
  return createPostgresDatabase(new pg.Pool({connectionString,max:1,connectionTimeoutMillis:5000,statement_timeout:30000}));
}

function postgresUrl(connectionString){
  let url;
  try{url=new URL(connectionString)}catch{throw Error('Invalid PostgreSQL connection configuration.')}
  if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.username){
    throw Error('Invalid PostgreSQL connection configuration.');
  }
  return url;
}
