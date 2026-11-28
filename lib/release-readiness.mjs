import { migrationStatus } from './migrations.mjs';

export async function releaseReadiness(db,env=process.env) {
  const checks={
    production:env.VERCEL_ENV==='production',
    canonicalOrigin:env.LAB_APP_URL==='https://ai-trading-lab-accelerate-dabb0854.vercel.app',
    unusedDatabaseBindingsAbsent:[
      'DATABASE_URL_UNPOOLED','DATABASE_POSTGRES_URL_NON_POOLING','DATABASE_POSTGRES_URL_NO_SSL',
      'DATABASE_PGPASSWORD','DATABASE_POSTGRES_PASSWORD'
    ].every(key=>!env[key]),
    cronAuthenticated:Boolean(env.CRON_SECRET),
    externalPaperDisabled:env.LAB_EXTERNAL_PAPER_ENABLED!=='1',
    paidInferenceDisabled:env.LAB_RESEARCH_AI_ENABLED!=='1',
    database:false,migrationHistory:false,runtimeLeastPrivilege:false
  };
  let migrations=null;
  try {
    if (db) {
      const { rows }=await db.query(`
        SELECT
          NOT has_schema_privilege(current_user,'public','CREATE')
          AND has_table_privilege(current_user,'public.accelerate_migrations','SELECT')
          AND NOT has_table_privilege(current_user,'public.accelerate_migrations','INSERT')
          AND NOT has_any_column_privilege(current_user,'public.accelerate_migrations','UPDATE')
          AND NOT has_table_privilege(current_user,'public.accelerate_migrations','DELETE,TRUNCATE')
          AND has_table_privilege(current_user,'public.accelerate_audit_events','INSERT')
          AND NOT has_table_privilege(current_user,'public.accelerate_audit_events','SELECT,DELETE,TRUNCATE')
          AND NOT has_any_column_privilege(current_user,'public.accelerate_audit_events','UPDATE')
          AND NOT EXISTS (
            SELECT 1 FROM pg_class
            WHERE oid IN ('public.accelerate_migrations'::regclass,'public.accelerate_audit_events'::regclass)
              AND pg_has_role(relowner,'USAGE')
          ) AS isolated
      `);
      checks.database=true;
      checks.runtimeLeastPrivilege=rows[0]?.isolated===true;
      const state=await migrationStatus(db);
      migrations={applied:state.applied,pending:state.pending.length};
      checks.migrationHistory=state.healthy===true;
    }
  } catch {
    // A failed privilege or migration query is a failed posture check, without details.
  }
  return {ready:Object.values(checks).every(Boolean),checks,migrations};
}
