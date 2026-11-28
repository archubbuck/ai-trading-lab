import { publishNext } from '@accelerate/messaging/outbox';
import { consumeOnce, enqueueOutbox, postgresOutbox } from '@accelerate/messaging/outbox/postgres';
import { artifactSha256 } from '@accelerate/data/provenance';
import { SourceInputError } from './research-sources.mjs';

const eventType = 'research.daily-report.v1';
const sections = ['research','portfolio','risk','failedJobs'];
const disabled = Object.freeze(Object.fromEntries(sections.map(key => [key,false])));
const dayMs = 86400000;
const batchLimit = 20;

export function closedReportWindow(now = new Date()) {
  const end = new Date(now.toISOString().slice(0,10) + 'T00:00:00Z');
  const start = new Date(end.getTime() - dayMs);
  return { day: start.toISOString().slice(0,10), start, end };
}

export async function reportMetrics(db, tenantId, { start, end }) {
  const { rows } = await db.query(`
    WITH books AS (
      SELECT id FROM lab_paper_books WHERE tenant_id=$1 AND created_at<$3
    ), valuations AS (
      SELECT recent.equity_minor,recent.cash_minor,recent.observed_at,prior.equity_minor AS prior_equity
      FROM books b JOIN LATERAL (
        SELECT equity_minor,cash_minor,observed_at FROM lab_paper_valuations
        WHERE book_id=b.id AND observed_at<$3 ORDER BY observed_at DESC LIMIT 1
      ) recent ON true LEFT JOIN LATERAL (
        SELECT equity_minor FROM lab_paper_valuations
        WHERE book_id=b.id AND observed_at<$2 ORDER BY observed_at DESC LIMIT 1
      ) prior ON true
    ), workflow_events AS (
      SELECT DISTINCT a.workflow_id,h.event->>'type' AS kind
      FROM lab_workflow_access a JOIN accelerate_workflow_history h ON h.instance_id=a.workflow_id
      WHERE a.tenant_id=$1 AND (h.event->>'at')::bigint >= extract(epoch FROM $2::timestamptz)*1000
        AND (h.event->>'at')::bigint < extract(epoch FROM $3::timestamptz)*1000
        AND h.event->>'type' IN ('completed','failed','compensation-failed')
    )
    SELECT
      (SELECT count(*)::int FROM workflow_events WHERE kind='completed') AS completed,
      (SELECT count(DISTINCT workflow_id)::int FROM workflow_events WHERE kind IN ('failed','compensation-failed')) AS failed,
      (SELECT count(*)::int FROM lab_discovery_candidates WHERE tenant_id=$1 AND retrieved_at >= $2 AND retrieved_at < $3) AS leads,
      (SELECT count(*)::int FROM lab_research_draft_reviews WHERE tenant_id=$1 AND decision='approved' AND created_at >= $2 AND created_at < $3) AS approved,
      (SELECT count(*)::int FROM books) AS books,
      (SELECT count(*)::int FROM lab_paper_halt_events h JOIN books b ON b.id=h.book_id
        WHERE h.halted AND h.occurred_at >= $2 AND h.occurred_at < $3) AS halts,
      (SELECT count(*)::int FROM lab_paper_order_events e JOIN books b ON b.id=e.book_id
        WHERE e.action='rejected' AND e.occurred_at >= $2 AND e.occurred_at < $3) AS rejections,
      (SELECT count(*)::int FROM lab_paper_order_events e JOIN books b ON b.id=e.book_id
        WHERE e.action='risk-denied' AND e.occurred_at >= $2 AND e.occurred_at < $3) AS denials,
      count(*)::int AS valued, count(*) FILTER(WHERE observed_at >= $2)::int AS fresh,
      count(prior_equity)::int AS comparable,
      sum(equity_minor)::text AS equity_minor,sum(cash_minor)::text AS cash_minor,
      sum(equity_minor-prior_equity)::text AS equity_change_minor
    FROM valuations
  `, [tenantId, start, end]);
  const m = rows[0];
  return {
    research: { completedJobs: m.completed, discoveredLeads: m.leads, approvedDrafts: m.approved },
    portfolio: {
      books: m.books, valued: m.valued, markedDuringDay: m.fresh, comparable: m.comparable,
      equityMinor: m.equity_minor, cashMinor: m.cash_minor, equityChangeMinor: m.equity_change_minor
    },
    risk: { halts: m.halts, rejectedOrders: m.rejections, riskDenials: m.denials },
    failedJobs: { total: m.failed }
  };
}

export async function saveReportPreferences(db,{ id, tenantId }, input) {
  if (!input || !sections.every(key => typeof input[key] === 'boolean')) {
    throw new SourceInputError('Choose whether to include each report section.');
  }
  const settings = Object.fromEntries(sections.map(key => [key,input[key]]));
  await db.query(`
    INSERT INTO lab_report_preferences(tenant_id,identity_id,settings) VALUES ($1,$2,$3::jsonb)
    ON CONFLICT (tenant_id,identity_id) DO UPDATE SET settings=EXCLUDED.settings
  `, [tenantId,id,JSON.stringify(settings)]);
}

export async function queueDailyReport(db,subject,now = new Date()) {
  const { tenantId,id } = subject;
  const window = closedReportWindow(now);
  const reportId = 'report-' + await artifactSha256(JSON.stringify([tenantId,id,window.day]));
  return db.transaction(async tx => {
    const { rows } = await tx.query(`
      SELECT p.settings FROM lab_report_preferences p JOIN lab_memberships m
      ON m.tenant_id=p.tenant_id AND m.identity_id=p.identity_id AND m.active
      WHERE p.tenant_id=$1 AND p.identity_id=$2
    `, [tenantId,id]);
    const settings = rows[0]?.settings;
    if (!settings || !sections.some(key => settings[key] === true)) return false;
    const metrics = await reportMetrics(tx,tenantId,window);
    const report = Object.fromEntries(sections.filter(key => settings[key] === true).map(key => [key,metrics[key]]));
    const inserted = await tx.query(`
      INSERT INTO lab_daily_reports(id,tenant_id,identity_id,report_day,body,settings)
      VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb) ON CONFLICT DO NOTHING RETURNING id
    `, [reportId,tenantId,id,window.day,JSON.stringify(report),JSON.stringify(settings)]);
    if (!inserted.rowCount) return false;
    await enqueueOutbox(tx,{ id:reportId,type:eventType,occurredAt:now.toISOString(),payload:{reportId} });
    return true;
  });
}

export async function deliverNextReport(db,{retryDelayMs=60000} = {}) {
  return publishNext(postgresOutbox(db),async event => {
    if (event.type !== eventType || event.payload?.reportId !== event.id) throw Error('Invalid report event');
    await consumeOnce(db,'daily-report-inbox',event,async tx => {
      const r = await tx.query(`
        UPDATE lab_daily_reports r SET delivered_at=clock_timestamp(),suppressed=NOT EXISTS (
          SELECT 1 FROM lab_report_preferences p JOIN lab_memberships m
            ON m.tenant_id=p.tenant_id AND m.identity_id=p.identity_id AND m.active
          WHERE p.tenant_id=r.tenant_id AND p.identity_id=r.identity_id AND p.settings=r.settings
        ) WHERE r.id=$1
      `, [event.id]);
      if (!r.rowCount) throw Error('Report delivery has no persisted report');
    });
  }, { leaseMs:15000,maxAttempts:3,retryDelayMs });
}

export async function tickDailyReports(db,now = new Date()) {
  const { day } = closedReportWindow(now);
  const { rows } = await db.query(`
    SELECT p.tenant_id AS "tenantId",p.identity_id AS id
    FROM lab_report_preferences p JOIN lab_memberships m
      ON m.tenant_id=p.tenant_id AND m.identity_id=p.identity_id AND m.active
    WHERE (p.settings @> '{"research":true}' OR p.settings @> '{"portfolio":true}'
       OR p.settings @> '{"risk":true}' OR p.settings @> '{"failedJobs":true}')
      AND NOT EXISTS (SELECT 1 FROM lab_daily_reports r WHERE r.tenant_id=p.tenant_id
        AND r.identity_id=p.identity_id AND r.report_day=$1)
    ORDER BY (SELECT max(report_day) FROM lab_daily_reports r
      WHERE r.tenant_id=p.tenant_id AND r.identity_id=p.identity_id) NULLS FIRST,p.tenant_id,p.identity_id
    LIMIT $2
  `, [day,batchLimit]);
  const queues = await Promise.allSettled(rows.map(subject => queueDailyReport(db,subject,now)));
  const deliveries = await Promise.allSettled(Array.from({length:batchLimit},() => deliverNextReport(db)));
  return {
    queued:queues.filter(result => result.status === 'fulfilled' && result.value).length,
    published:deliveries.filter(result => result.status === 'fulfilled' && result.value.status === 'published').length,
    failures:queues.filter(result => result.status === 'rejected').length +
      deliveries.filter(result => result.status === 'rejected' || ['retry','lease-lost','dead-letter'].includes(result.value.status)).length
  };
}

export async function readDailyReports(db,{ tenantId,id }) {
  const [preferences,reports] = await Promise.all([
    db.query('SELECT settings FROM lab_report_preferences WHERE tenant_id=$1 AND identity_id=$2',[tenantId,id]),
    db.query(`
      SELECT r.report_day::text AS day,
        CASE WHEN r.suppressed THEN 'suppressed' WHEN r.delivered_at IS NOT NULL THEN 'delivered'
             WHEN o.status='dead' THEN 'delivery-failed' ELSE 'pending' END AS status,
        o.attempt,r.delivered_at,CASE WHEN r.delivered_at IS NOT NULL AND NOT r.suppressed THEN r.body END AS body
      FROM lab_daily_reports r JOIN accelerate_outbox o ON o.id=r.id
      WHERE r.tenant_id=$1 AND r.identity_id=$2 ORDER BY r.report_day DESC LIMIT 21
    `,[tenantId,id])
  ]);
  return { preferences:preferences.rows[0]?.settings ?? disabled,reports:reports.rows };
}
