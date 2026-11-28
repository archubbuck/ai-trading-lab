import {migrate} from '@accelerate/data/migrations/postgres';
import {timeSeriesSchema} from '@accelerate/data/time-series/postgres';
import {provenanceSchema} from '@accelerate/data/provenance/postgres';
import {quotaMigration} from '@accelerate/http/rate-limit/postgres';
import {workflowMigration} from '@accelerate/messaging/workflows/postgres';
import {externalIdentitySchema} from '@accelerate/identity/authentication/postgres/external';
import {scopedAuthorizationSchema} from '@accelerate/identity/authorization/postgres/scoped';
export const manifest=[
  {"id":"lab-identity/1","statements":["CREATE TABLE IF NOT EXISTS accelerate_identities (\n  id text PRIMARY KEY,\n  email text UNIQUE,\n  display_name text\n)","CREATE UNIQUE INDEX IF NOT EXISTS accelerate_identities_email_lower_idx ON accelerate_identities (lower(email))","CREATE TABLE IF NOT EXISTS accelerate_sessions (\n  id text PRIMARY KEY,\n  identity_id text NOT NULL REFERENCES accelerate_identities(id) ON DELETE CASCADE,\n  created_at timestamptz NOT NULL,\n  expires_at timestamptz NOT NULL,\n  CONSTRAINT accelerate_sessions_valid_expiry CHECK (expires_at > created_at)\n)","CREATE INDEX IF NOT EXISTS accelerate_sessions_expiry_idx ON accelerate_sessions(expires_at)","CREATE TABLE IF NOT EXISTS authorization_roles (\n  id text PRIMARY KEY,\n  role_key text NOT NULL UNIQUE,\n  name text NOT NULL,\n  active boolean NOT NULL DEFAULT true\n)","CREATE TABLE IF NOT EXISTS authorization_role_permissions (\n  role_id text NOT NULL REFERENCES authorization_roles(id) ON DELETE CASCADE,\n  permission_key text NOT NULL,\n  PRIMARY KEY (role_id, permission_key)\n)","CREATE TABLE IF NOT EXISTS authorization_user_roles (\n  user_id text NOT NULL,\n  role_id text NOT NULL REFERENCES authorization_roles(id) ON DELETE CASCADE,\n  PRIMARY KEY (user_id, role_id)\n)","CREATE INDEX IF NOT EXISTS authorization_user_roles_role_idx ON authorization_user_roles(role_id)"]},
  {id:'lab-external-identity/1',requires:['lab-identity/1'],statements:externalIdentitySchema},
  {id:'lab-scoped-grants/1',requires:['lab-identity/1'],statements:scopedAuthorizationSchema},
  {"id":"lab-tenant-access/1","requires":["lab-identity/1","lab-backtest-batches/1","accelerate-workflows/1"],"statements":["CREATE TABLE IF NOT EXISTS lab_tenants (id text PRIMARY KEY, name text NOT NULL)","CREATE TABLE IF NOT EXISTS lab_memberships (tenant_id text NOT NULL REFERENCES lab_tenants(id), identity_id text NOT NULL REFERENCES accelerate_identities(id), active boolean NOT NULL DEFAULT true, PRIMARY KEY(tenant_id,identity_id))","CREATE TABLE IF NOT EXISTS lab_session_tenants (session_id text PRIMARY KEY REFERENCES accelerate_sessions(id) ON DELETE CASCADE, tenant_id text NOT NULL REFERENCES lab_tenants(id))","CREATE TABLE IF NOT EXISTS lab_batch_access (tenant_id text NOT NULL REFERENCES lab_tenants(id), batch_id text NOT NULL REFERENCES lab_backtest_batches(id), PRIMARY KEY(tenant_id,batch_id))","CREATE TABLE IF NOT EXISTS lab_workflow_access (workflow_id text PRIMARY KEY REFERENCES accelerate_workflows(id), tenant_id text NOT NULL REFERENCES lab_tenants(id), identity_id text NOT NULL REFERENCES accelerate_identities(id))","INSERT INTO authorization_roles(id,role_key,name,active) VALUES ('viewer','viewer','Viewer',true),('researcher','researcher','Researcher',true),('risk-admin','risk-admin','Risk administrator',true),('paper-trader','paper-trader','Paper trader',true),('service','service','Service principal',true) ON CONFLICT DO NOTHING","INSERT INTO authorization_role_permissions(role_id,permission_key) VALUES ('viewer','research.read'),('researcher','research.read'),('researcher','backtests.run'),('risk-admin','research.read'),('risk-admin','risk.manage'),('paper-trader','research.read'),('paper-trader','paper.execute'),('service','jobs.advance') ON CONFLICT DO NOTHING"]},
  workflowMigration,
  {id:'lab-time-series/1',statements:timeSeriesSchema},
  {id:'lab-provenance/1',statements:provenanceSchema},
  quotaMigration,
  {id:'lab-datasets/1',requires:['lab-provenance/1','lab-time-series/1'],statements:[
    'CREATE TABLE IF NOT EXISTS lab_datasets (id text PRIMARY KEY, query_key text NOT NULL, retrieved_at timestamptz NOT NULL, payload jsonb NOT NULL)',
    'CREATE INDEX IF NOT EXISTS lab_datasets_query ON lab_datasets(query_key,retrieved_at DESC)'
  ]},
  {id:'lab-backtest-batches/1',requires:['lab-datasets/1'],statements:[
    'CREATE TABLE IF NOT EXISTS lab_backtest_batches (id text PRIMARY KEY, payload jsonb NOT NULL, created_at timestamptz NOT NULL)',
    'CREATE INDEX IF NOT EXISTS lab_backtest_batches_created ON lab_backtest_batches(created_at DESC,id DESC)'
  ]}
];
export const migrateLab=(db,options)=>migrate(db,manifest,options);
