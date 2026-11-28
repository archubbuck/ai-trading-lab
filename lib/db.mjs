import pg from 'pg';
import {createPostgresDatabase} from '@accelerate/data/postgres';
let runtime;
export function runtimeDb(){
  // Preview and local execution must never silently connect to production storage.
  if(process.env.VERCEL_ENV==='preview')return null;
  if(!process.env.VERCEL&&process.env.LAB_LOCAL_DEMO==='1')return null;
  if(!process.env.DATABASE_URL)return null;
  if(!runtime)runtime=createPostgresDatabase(new pg.Pool({connectionString:process.env.DATABASE_URL,max:3,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:10000}));
  return runtime;
}
export function migrationDb(){
  if(!process.env.DATABASE_URL_UNPOOLED)throw Error('Direct migration connection is required.');
  return createPostgresDatabase(new pg.Pool({connectionString:process.env.DATABASE_URL_UNPOOLED,max:1,connectionTimeoutMillis:5000,statement_timeout:30000}));
}
