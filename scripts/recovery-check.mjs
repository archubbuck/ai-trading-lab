import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { createPostgresDatabase } from '@accelerate/data/postgres';
import { migrationStatus } from '../lib/migrations.mjs';

export async function inspectRecovery(db) {
  return db.transaction(async tx=>{
    const migration=await migrationStatus(tx);
    const { rows }=await tx.query(`
      SELECT (SELECT count(*)::text FROM lab_tenants) AS tenants,
             (SELECT count(*)::text FROM lab_datasets) AS datasets,
             (SELECT count(*)::text FROM accelerate_workflows) AS workflows,
             (SELECT count(*)::text FROM lab_paper_books) AS paper_books,
             (SELECT count(*)::text FROM accelerate_ledger_journals) AS paper_journals
    `);
    return {
      passed:migration.healthy, readOnly:true,
      appliedMigrations:migration.applied,pendingMigrations:migration.pending.length,
      counts:rows[0]
    };
  },{readOnly:true,isolationLevel:'repeatable read'});
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const connectionString=process.env.LAB_RECOVERY_DATABASE_URL;
  if (!connectionString || process.env.VERCEL) {
    console.error('Set LAB_RECOVERY_DATABASE_URL for the isolated restore in your operator environment.');
    process.exitCode=1;
  } else {
    const db=createPostgresDatabase(new pg.Pool({connectionString,max:1,connectionTimeoutMillis:5000,statement_timeout:15000}));
    try {
      const result=await inspectRecovery(db);
      console.log(JSON.stringify(result,null,2));
      if (!result.passed) process.exitCode=1;
    } catch {
      console.error('Recovery verification failed. Check database access, schema and migration history privately.');
      process.exitCode=1;
    } finally { await db.close(); }
  }
}
