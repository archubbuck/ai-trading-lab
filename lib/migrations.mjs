import {ledgerSchema} from '@accelerate/data/ledger/postgres';
import {migrate} from '@accelerate/data/migrations/postgres';
import {planMigrations} from '@accelerate/data/migrations';
import {timeSeriesSchema} from '@accelerate/data/time-series/postgres';
import {provenanceSchema} from '@accelerate/data/provenance/postgres';
import {quotaMigration} from '@accelerate/http/rate-limit/postgres';
import {workflowMigration} from '@accelerate/messaging/workflows/postgres';
import {externalIdentitySchema} from '@accelerate/identity/authentication/postgres/external';
import {scopedAuthorizationSchema} from '@accelerate/identity/authorization/postgres/scoped';
import {documentIngestionSchema} from '@accelerate/data/document-ingestion/postgres';
import {searchSchema} from '@accelerate/data/search/postgres';
import {usageBudgetSchema} from '@accelerate/ai/usage/postgres';
import {schedulerMigration} from '@accelerate/messaging/scheduler/postgres';
import {outboxMigration} from '@accelerate/messaging/outbox/postgres';
import {idempotencyMigration} from '@accelerate/data/idempotency/postgres';
export const manifest=[
  {id:'lab-practice-accounts/1',statements:[
    "CREATE TABLE lab_practice_accounts (owner_hash text PRIMARY KEY CHECK (owner_hash ~ '^[0-9a-f]{64}$'), actions jsonb NOT NULL CHECK (jsonb_typeof(actions)='array' AND jsonb_array_length(actions) BETWEEN 1 AND 64))"
  ]},
  {id:'lab-practice-rentcast-budget/1',requires:['lab-practice-property-marks/1'],statements:[
    'CREATE TABLE lab_practice_rentcast_requests (instrument_id text NOT NULL, resource text NOT NULL, requested_at timestamptz NOT NULL DEFAULT clock_timestamp())',
    'CREATE INDEX lab_practice_rentcast_requests_time ON lab_practice_rentcast_requests(requested_at)'
  ]},
  {id:'lab-practice-property-marks/1',requires:['lab-audit/1'],statements:[
    'CREATE TABLE lab_practice_property_marks (instrument_id text NOT NULL, observed_at timestamptz NOT NULL, payload jsonb NOT NULL, PRIMARY KEY(instrument_id,observed_at))',
    'CREATE TRIGGER lab_practice_property_marks_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_practice_property_marks FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()'
  ]},
  {id:'lab-practice-trades/1',requires:['lab-practice-accounts/1','lab-audit/1'],statements:[
    'ALTER TABLE lab_practice_accounts ADD COLUMN state jsonb',
    'ALTER TABLE lab_practice_accounts DROP CONSTRAINT lab_practice_accounts_actions_check',
    "ALTER TABLE lab_practice_accounts ADD CONSTRAINT lab_practice_accounts_actions_check CHECK (jsonb_typeof(actions)='array' AND jsonb_array_length(actions) <= 64)",
    "CREATE FUNCTION lab_guard_legacy_practice_actions() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.state IS NOT NULL THEN RAISE EXCEPTION 'Practice account uses shared state'; END IF; RETURN NEW; END; $$",
    'CREATE TRIGGER lab_legacy_practice_actions_guard BEFORE UPDATE OF actions ON lab_practice_accounts FOR EACH ROW EXECUTE FUNCTION lab_guard_legacy_practice_actions()',
    'CREATE TABLE lab_practice_fills (owner_hash text NOT NULL REFERENCES lab_practice_accounts(owner_hash), order_id uuid NOT NULL, revision bigint NOT NULL CHECK (revision > 0), request jsonb NOT NULL, receipt jsonb NOT NULL, PRIMARY KEY(owner_hash,order_id), UNIQUE(owner_hash,revision))',
    'CREATE TRIGGER lab_practice_fills_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_practice_fills FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()'
  ]},
  {id:'lab-paper-close-valuations/1',requires:['lab-paper-valuations/1','lab-paper-broker-reconciliation/1','lab-market-sync/1'],statements:[
    'ALTER TABLE lab_paper_books ADD COLUMN close_valuation_since timestamptz, ADD COLUMN close_valuation_attempted_at timestamptz, ADD COLUMN close_valuation_status text',
    'CREATE INDEX lab_paper_close_valuation_candidates ON lab_paper_books(close_valuation_attempted_at NULLS FIRST,id) WHERE close_valuation_since IS NOT NULL',
    'ALTER TABLE lab_paper_valuations ADD COLUMN price_source text, ADD COLUMN recorded_at timestamptz'
  ]},
  {id:'lab-scheduled-evaluations/1',requires:['lab-strategies/1','lab-market-sync/1'],statements:[
    'CREATE TABLE lab_scheduled_evaluations (tenant_id text PRIMARY KEY, identity_id text NOT NULL, symbol text NOT NULL, benchmark text NOT NULL, strategy text NOT NULL, version text NOT NULL, enabled boolean NOT NULL DEFAULT false, last_attempt timestamptz, FOREIGN KEY(tenant_id,identity_id) REFERENCES lab_memberships(tenant_id,identity_id), FOREIGN KEY(strategy,version) REFERENCES lab_strategy_versions(id,version), CHECK(symbol<>benchmark))'
  ]},
  {id:'lab-paper-dispatch/1',requires:['lab-paper-broker-fills/1','lab-paper-orders/1'],statements:[
    'CREATE TABLE lab_paper_dispatches (tenant_id text NOT NULL,book_id text NOT NULL,order_id text NOT NULL,workflow_id text NOT NULL UNIQUE REFERENCES accelerate_workflows(id),finished_at timestamptz,PRIMARY KEY(book_id,order_id),FOREIGN KEY(tenant_id,book_id) REFERENCES lab_paper_books(tenant_id,id),FOREIGN KEY(book_id,order_id) REFERENCES lab_paper_orders(book_id,id))',
    'CREATE UNIQUE INDEX lab_paper_one_active_dispatch ON lab_paper_dispatches(book_id) WHERE finished_at IS NULL'
  ]},
  {id:'lab-paper-broker-fills/1',requires:['lab-paper-broker-reconciliation/1','lab-paper-orders/1'],statements:[
    'CREATE TABLE lab_paper_broker_orders (tenant_id text NOT NULL, book_id text NOT NULL, order_id text NOT NULL, client_id text NOT NULL UNIQUE, broker_order_id uuid NOT NULL UNIQUE, submitted_at timestamptz NOT NULL, PRIMARY KEY(book_id,order_id), FOREIGN KEY(book_id,order_id) REFERENCES lab_paper_orders(book_id,id), FOREIGN KEY(tenant_id,book_id) REFERENCES lab_paper_books(tenant_id,id), FOREIGN KEY(book_id) REFERENCES lab_paper_broker_accounts(book_id))',
    'CREATE TABLE lab_paper_broker_fills (book_id text NOT NULL, order_id text NOT NULL, activity_id text NOT NULL, fill_id text NOT NULL, fingerprint text NOT NULL, PRIMARY KEY(book_id,activity_id), UNIQUE(book_id,fill_id), FOREIGN KEY(book_id,order_id) REFERENCES lab_paper_broker_orders(book_id,order_id), FOREIGN KEY(book_id,fill_id) REFERENCES lab_paper_fills(book_id,id))',
    "CREATE TABLE lab_paper_broker_cancels (book_id text NOT NULL,order_id text NOT NULL,state text NOT NULL CHECK(state IN ('pending','unknown','requested','terminal')),broker_status text,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(book_id,order_id),FOREIGN KEY(book_id,order_id) REFERENCES lab_paper_broker_orders(book_id,order_id))",
    'CREATE TRIGGER lab_paper_broker_fills_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_paper_broker_fills FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()'
  ]},
  {id:'lab-paper-broker-reconciliation/1',requires:['lab-paper-broker-intents/1','lab-paper-fills/1','lab-audit/1'],statements:[
    'CREATE TABLE lab_paper_broker_accounts (tenant_id text NOT NULL,book_id text PRIMARY KEY,account_id text NOT NULL UNIQUE,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),FOREIGN KEY (tenant_id,book_id) REFERENCES lab_paper_books(tenant_id,id))',
    'CREATE TABLE lab_paper_broker_checks (tenant_id text NOT NULL,book_id text NOT NULL,id uuid NOT NULL,actor_id text NOT NULL REFERENCES accelerate_identities(id),checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),checks jsonb NOT NULL,PRIMARY KEY (book_id,id),FOREIGN KEY (tenant_id,book_id) REFERENCES lab_paper_books(tenant_id,id),FOREIGN KEY (book_id) REFERENCES lab_paper_broker_accounts(book_id))',
    'CREATE INDEX lab_paper_broker_checks_latest ON lab_paper_broker_checks(book_id,checked_at DESC,id DESC)',
    'CREATE TRIGGER lab_paper_broker_checks_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_paper_broker_checks FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()'
  ]},
  idempotencyMigration,
  {id:'lab-paper-broker-intents/1',requires:['accelerate-idempotency/1'],statements:[
    'CREATE TABLE lab_paper_broker_intents (key text PRIMARY KEY, fingerprint text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp())'
  ]},
  outboxMigration,
  {id:'lab-daily-reports/1',requires:['accelerate-outbox/1','lab-source-discovery/1','lab-research-draft-review/1','lab-paper-valuations/1'],statements:[
    'CREATE TABLE lab_report_preferences (tenant_id text NOT NULL, identity_id text NOT NULL, settings jsonb NOT NULL, PRIMARY KEY(tenant_id,identity_id), FOREIGN KEY(tenant_id,identity_id) REFERENCES lab_memberships(tenant_id,identity_id))',
    'CREATE TABLE lab_daily_reports (id text PRIMARY KEY, tenant_id text NOT NULL, identity_id text NOT NULL, report_day date NOT NULL, body jsonb NOT NULL, settings jsonb NOT NULL, delivered_at timestamptz, suppressed boolean NOT NULL DEFAULT false, UNIQUE(tenant_id,identity_id,report_day), FOREIGN KEY(tenant_id,identity_id) REFERENCES lab_memberships(tenant_id,identity_id), CHECK (NOT suppressed OR delivered_at IS NOT NULL))'
  ]},
  schedulerMigration,
  {id:'lab-source-discovery/1',requires:['accelerate-scheduler/1','lab-research-sources/1'],statements:[
    'CREATE TABLE lab_discovery_settings (tenant_id text PRIMARY KEY REFERENCES lab_tenants(id), identity_id text NOT NULL REFERENCES accelerate_identities(id), schedule_id text NOT NULL REFERENCES accelerate_schedules(id), topic text NOT NULL, weekday smallint NOT NULL CHECK(weekday BETWEEN 0 AND 6))',
    'CREATE TABLE lab_discovery_notices (workflow_id text PRIMARY KEY REFERENCES lab_workflow_access(workflow_id), tenant_id text NOT NULL REFERENCES lab_tenants(id), receipt jsonb NOT NULL)',
    "CREATE TABLE lab_discovery_candidates (tenant_id text NOT NULL REFERENCES lab_tenants(id), doi text NOT NULL, title text NOT NULL, url text NOT NULL, workflow_id text NOT NULL REFERENCES lab_workflow_access(workflow_id), retrieved_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','dismissed')), reason text, reviewer_id text REFERENCES accelerate_identities(id), reviewed_at timestamptz, PRIMARY KEY(tenant_id,doi), CHECK ((status='pending')=(reviewed_at IS NULL)), CHECK ((reviewed_at IS NULL)=(reviewer_id IS NULL)), CHECK ((reviewed_at IS NULL)=(reason IS NULL)))"
  ]},
  {id:'lab-research-draft-review/1',requires:['lab-research-ai-budget/1','lab-audit/1'],statements:[
    "CREATE TABLE lab_research_draft_reviews (workflow_id text PRIMARY KEY REFERENCES lab_workflow_access(workflow_id), tenant_id text NOT NULL REFERENCES lab_tenants(id), draft_id text NOT NULL REFERENCES lab_research_drafts(id), reviewer_id text NOT NULL REFERENCES accelerate_identities(id), decision text NOT NULL CHECK(decision IN ('approved','rejected')), reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 500), created_at timestamptz NOT NULL DEFAULT clock_timestamp())",
    'CREATE TRIGGER lab_research_draft_review_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_research_draft_reviews FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()'
  ]},
  {id:'lab-research-ai-budget/1',requires:['lab-research-sources/1'],statements:[
    ...usageBudgetSchema,
    'CREATE TABLE lab_research_drafts (id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES lab_tenants(id), result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now())'
  ]},
  {id:'lab-research-sources/1',requires:['lab-provenance/1','lab-tenant-access/1'],statements:[
    ...documentIngestionSchema,...searchSchema,
    'CREATE TABLE lab_research_source_objects (scope text NOT NULL, key text NOT NULL, sha256 text NOT NULL, payload bytea NOT NULL CHECK(octet_length(payload) BETWEEN 1 AND 65536), PRIMARY KEY(scope,key))'
  ]},
  {id:'lab-market-watchlists/1',requires:['lab-market-sync/1','lab-tenant-access/1'],statements:[
    'CREATE TABLE lab_personal_market_watchlists (tenant_id text NOT NULL, identity_id text NOT NULL, symbols text[] NOT NULL DEFAULT ARRAY[]::text[] CHECK(cardinality(symbols)<=25), PRIMARY KEY(tenant_id,identity_id), FOREIGN KEY(tenant_id,identity_id) REFERENCES lab_memberships(tenant_id,identity_id))',
    'ALTER TABLE lab_market_watch ADD COLUMN last_error text'
  ]},
  {id:'lab-paper-valuations/1',requires:['lab-paper-orders/1','lab-audit/1'],statements:[
    'CREATE TABLE lab_paper_valuations (book_id text NOT NULL REFERENCES lab_paper_books(id), observed_at timestamptz NOT NULL, session_date date NOT NULL, cash_minor numeric(30,0) NOT NULL, equity_minor numeric(30,0) NOT NULL, positions jsonb NOT NULL, benchmark_minor numeric(30,0), benchmark_at timestamptz, PRIMARY KEY(book_id,observed_at), CHECK ((benchmark_minor IS NULL) = (benchmark_at IS NULL)), CHECK (benchmark_minor > 0))',
    'CREATE TRIGGER lab_paper_valuations_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_paper_valuations FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()'
  ]},
  {"id":"lab-paper-orders/1","requires":["lab-paper-fills/1"],"statements":["CREATE TABLE lab_paper_orders (book_id text NOT NULL REFERENCES lab_paper_books(id), id text NOT NULL, fingerprint text NOT NULL, payload jsonb NOT NULL, proposed_by text NOT NULL, state text NOT NULL CHECK(state IN ('proposed','approved','rejected','cancelled','simulated')), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(book_id,id))","CREATE TABLE lab_paper_order_events (id text PRIMARY KEY, book_id text NOT NULL, order_id text NOT NULL, actor_id text NOT NULL, action text NOT NULL, reason text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(book_id,order_id) REFERENCES lab_paper_orders(book_id,id))","CREATE TRIGGER lab_paper_order_events_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_paper_order_events FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()","CREATE TABLE lab_paper_risk_marks (book_id text PRIMARY KEY REFERENCES lab_paper_books(id), peak_equity text NOT NULL, day_opening_equity text NOT NULL, session_date date NOT NULL, marked_at timestamptz NOT NULL)"]},
  {"id":"lab-paper-fills/1","requires":["lab-paper-books/1","lab-audit/1"],"statements":["CREATE TABLE lab_paper_fills (book_id text NOT NULL REFERENCES lab_paper_books(id), id text NOT NULL, fingerprint text NOT NULL, payload jsonb NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(book_id,id))","CREATE TRIGGER lab_paper_fills_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_paper_fills FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()","CREATE TABLE lab_paper_halt_events (id text PRIMARY KEY, book_id text NOT NULL REFERENCES lab_paper_books(id), actor_id text NOT NULL, halted boolean NOT NULL, reason text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now())","CREATE TRIGGER lab_paper_halt_events_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_paper_halt_events FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()"]},
  {"id":"lab-paper-books/1","requires":["lab-tenant-access/1","lab-ledger/1"],"statements":["CREATE TABLE lab_paper_books (id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES lab_tenants(id), name text NOT NULL, halted boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(tenant_id,id))","CREATE TABLE lab_paper_positions (book_id text NOT NULL REFERENCES lab_paper_books(id), symbol text NOT NULL, shares bigint NOT NULL CHECK(shares>=0), cost_minor numeric(30,0) NOT NULL CHECK(cost_minor>=0), PRIMARY KEY(book_id,symbol))"]},
  {id:'lab-ledger/1',statements:ledgerSchema},
  {"id":"lab-strategy-review-role/1","requires":["lab-strategies/1"],"statements":["INSERT INTO authorization_roles(id,role_key,name,active) VALUES ('strategy-reviewer','strategy-reviewer','Strategy reviewer',true) ON CONFLICT DO NOTHING","INSERT INTO authorization_role_permissions(role_id,permission_key) VALUES ('strategy-reviewer','research.read'),('strategy-reviewer','research.review') ON CONFLICT DO NOTHING"]},
  {"id":"lab-market-sync/1","requires":["lab-datasets/1"],"statements":["CREATE TABLE lab_market_leases (key text PRIMARY KEY, owner text NOT NULL, expires_at timestamptz NOT NULL)","CREATE TABLE lab_provider_health (provider text PRIMARY KEY, failures integer NOT NULL DEFAULT 0, open_until timestamptz, updated_at timestamptz NOT NULL DEFAULT now())","CREATE TABLE lab_market_watch (symbol text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true, last_session date, last_attempt timestamptz, last_success timestamptz, status text NOT NULL DEFAULT 'pending', dataset_id text REFERENCES lab_datasets(id))","CREATE TABLE lab_market_sessions (session_date date PRIMARY KEY, open_at timestamptz NOT NULL, close_at timestamptz NOT NULL, source text NOT NULL, retrieved_at timestamptz NOT NULL DEFAULT now(), CHECK(close_at>open_at))","CREATE TABLE lab_market_calendar_ranges (start_date date NOT NULL, end_date date NOT NULL, retrieved_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(start_date,end_date))","CREATE TABLE lab_daily_bars (symbol text NOT NULL, feed text NOT NULL, adjustment text NOT NULL, session_date date NOT NULL, payload jsonb NOT NULL, retrieved_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(symbol,feed,adjustment,session_date))"]},
  {"id":"lab-strategies/1","requires":["lab-audit/1"],"statements":["CREATE TABLE lab_strategy_versions (id text NOT NULL, version text NOT NULL, spec jsonb NOT NULL, sha256 text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(id,version))","CREATE TRIGGER lab_strategy_versions_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_strategy_versions FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()","CREATE TABLE lab_strategy_review (tenant_id text NOT NULL REFERENCES lab_tenants(id), strategy_id text NOT NULL, version text NOT NULL, state text NOT NULL CHECK(state IN ('candidate','validated','approved','rejected','retired')), PRIMARY KEY(tenant_id,strategy_id,version), FOREIGN KEY(strategy_id,version) REFERENCES lab_strategy_versions(id,version))","CREATE TABLE lab_strategy_review_events (id text PRIMARY KEY, tenant_id text NOT NULL, strategy_id text NOT NULL, version text NOT NULL, previous_state text NOT NULL, next_state text NOT NULL, actor_id text NOT NULL, evidence text NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(), FOREIGN KEY(tenant_id,strategy_id,version) REFERENCES lab_strategy_review(tenant_id,strategy_id,version))","CREATE TRIGGER lab_strategy_review_events_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON lab_strategy_review_events FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()"]},
  {"id":"lab-audit/1","requires":["lab-tenant-access/1"],"statements":["CREATE TABLE IF NOT EXISTS accelerate_audit_events (\n id text PRIMARY KEY,\n occurred_at timestamptz NOT NULL,\n actor_id text,\n action text NOT NULL,\n resource text NOT NULL,\n resource_id text,\n outcome text NOT NULL CHECK (outcome IN ('success','failure')),\n metadata jsonb NOT NULL DEFAULT '{}'::jsonb\n)","CREATE INDEX IF NOT EXISTS accelerate_audit_events_lookup_idx ON accelerate_audit_events(occurred_at DESC, id DESC)","CREATE INDEX IF NOT EXISTS accelerate_audit_events_actor_idx ON accelerate_audit_events(actor_id, occurred_at DESC)","CREATE FUNCTION lab_reject_audit_mutation() RETURNS trigger LANGUAGE plpgsql AS \u0024\u0024 BEGIN RAISE EXCEPTION 'Audit events are append-only'; END; \u0024\u0024","CREATE TRIGGER lab_audit_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON accelerate_audit_events FOR EACH STATEMENT EXECUTE FUNCTION lab_reject_audit_mutation()"]},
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

export async function migrationStatus(db){
  const {rows}=await db.query('SELECT id,checksum FROM accelerate_migrations ORDER BY id');
  const definitions=new Set(manifest.map(migration=>migration.id));
  const unexpected=rows.filter(row=>!definitions.has(row.id)).map(row=>row.id);
  const pending=(await planMigrations(manifest,rows)).map(migration=>migration.id);
  return {applied:rows.length,pending,healthy:!pending.length&&!unexpected.length};
}
