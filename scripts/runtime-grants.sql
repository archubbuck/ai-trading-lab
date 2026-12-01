-- Apply as the migration owner, after creating the restricted lab_runtime login.
GRANT CONNECT ON DATABASE neondb TO lab_runtime;
GRANT USAGE ON SCHEMA public TO lab_runtime;

GRANT SELECT ON
  public.accelerate_migrations,
  public.accelerate_identities,
  public.authorization_roles,
  public.authorization_role_permissions,
  public.authorization_scoped_assignments,
  public.lab_memberships
TO lab_runtime;

GRANT SELECT, INSERT ON
  public.accelerate_ledger_accounts,
  public.accelerate_ledger_journals,
  public.accelerate_ledger_lines,
  public.accelerate_observations,
  public.accelerate_workflow_history,
  public.lab_backtest_batches,
  public.lab_batch_access,
  public.lab_paper_fills,
  public.lab_paper_order_events,
  public.lab_paper_valuations,
  public.lab_strategy_versions,
  public.lab_strategy_review_events,
  public.lab_workflow_access
TO lab_runtime;

-- Locked reads require UPDATE privilege, even when no row is modified.
GRANT SELECT, INSERT, UPDATE ON
  public.accelerate_ledger_books,
  public.accelerate_time_series,
  public.accelerate_workflows,
  public.lab_daily_bars,
  public.lab_datasets,
  public.lab_market_calendar_ranges,
  public.lab_market_sessions,
  public.lab_personal_market_watchlists,
  public.lab_paper_books,
  public.lab_paper_orders,
  public.lab_paper_positions,
  public.lab_paper_risk_marks,
  public.lab_provider_health,
  public.lab_strategy_review
TO lab_runtime;

GRANT SELECT, UPDATE ON public.lab_market_watch TO lab_runtime;
GRANT SELECT, INSERT ON public.lab_practice_accounts TO lab_runtime;
GRANT UPDATE (actions, state) ON public.lab_practice_accounts TO lab_runtime;
GRANT SELECT, INSERT ON public.lab_practice_fills TO lab_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.accelerate_quotas, public.lab_market_leases TO lab_runtime;
GRANT INSERT ON public.accelerate_audit_events, public.lab_paper_halt_events, public.accelerate_provenance_artifacts TO lab_runtime;
GRANT SELECT ON public.lab_paper_halt_events TO lab_runtime;

GRANT SELECT, INSERT, UPDATE ON public.accelerate_ingestion_sources, public.accelerate_search_passages TO lab_runtime;
GRANT SELECT, INSERT ON public.accelerate_ingestion_documents, public.lab_research_source_objects TO lab_runtime;
GRANT INSERT ON public.accelerate_provenance_transformations, public.accelerate_provenance_inputs TO lab_runtime;

GRANT SELECT ON public.accelerate_usage_budgets TO lab_runtime;
GRANT UPDATE (spent_micros, held_micros) ON public.accelerate_usage_budgets TO lab_runtime;
GRANT SELECT, INSERT, UPDATE ON public.accelerate_usage_reservations TO lab_runtime;
GRANT SELECT, INSERT ON public.lab_research_drafts TO lab_runtime;
GRANT SELECT, INSERT ON public.lab_research_draft_reviews TO lab_runtime;

GRANT SELECT, INSERT ON public.accelerate_schedules, public.accelerate_schedule_history,
  public.lab_discovery_notices, public.lab_discovery_candidates TO lab_runtime;
GRANT UPDATE (status,next_at) ON public.accelerate_schedules TO lab_runtime;
GRANT UPDATE (status,reason,reviewer_id,reviewed_at) ON public.lab_discovery_candidates TO lab_runtime;
GRANT SELECT, INSERT, UPDATE ON public.lab_discovery_settings TO lab_runtime;

GRANT SELECT, INSERT ON public.accelerate_outbox, public.accelerate_outbox_receipts, public.lab_daily_reports TO lab_runtime;
GRANT UPDATE (status,attempt,available_at,token,published_at) ON public.accelerate_outbox TO lab_runtime;
GRANT UPDATE (delivered_at,suppressed) ON public.lab_daily_reports TO lab_runtime;
GRANT SELECT, INSERT, UPDATE ON public.lab_report_preferences TO lab_runtime;

GRANT SELECT, INSERT ON public.lab_paper_broker_intents TO lab_runtime;
GRANT SELECT, INSERT, UPDATE ON public.accelerate_idempotency TO lab_runtime;

GRANT SELECT ON public.lab_paper_broker_accounts TO lab_runtime;
GRANT SELECT, INSERT ON public.lab_paper_broker_checks TO lab_runtime;

GRANT SELECT, INSERT ON public.lab_paper_broker_orders, public.lab_paper_broker_fills, public.lab_paper_broker_cancels TO lab_runtime;
GRANT UPDATE (state,broker_status,updated_at) ON public.lab_paper_broker_cancels TO lab_runtime;

GRANT SELECT, INSERT ON public.lab_paper_dispatches TO lab_runtime;
GRANT UPDATE (finished_at) ON public.lab_paper_dispatches TO lab_runtime;
GRANT SELECT, INSERT, UPDATE ON public.lab_scheduled_evaluations TO lab_runtime;

GRANT SELECT, INSERT ON public.lab_practice_property_marks TO lab_runtime;
GRANT SELECT, INSERT ON public.lab_practice_rentcast_requests TO lab_runtime;
