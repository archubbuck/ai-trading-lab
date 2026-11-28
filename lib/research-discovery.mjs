import { createPostgresScheduler } from '@accelerate/messaging/scheduler/postgres';
import { DurableWorkflowRunner } from '@accelerate/messaging/workflows';
import { createPostgresWorkflowStore } from '@accelerate/messaging/workflows/postgres';
import { artifactSha256 } from '@accelerate/data/provenance';
import { fetchCrossref, normalizeDiscoveryItems } from './discovery-feeds.mjs';
import { SourceInputError } from './research-sources.mjs';

export const discoveryDefinition = {
  name: 'source-discovery', version: 1, concurrency: 1, stages: [
    { id: 'discover', kind: 'task', handler: 'crossref-v1', attempts: 3, timeoutMs: 15000, retryMs: 10000 },
    { id: 'queue', kind: 'task', handler: 'discovery-queue-v1', attempts: 3, timeoutMs: 10000, retryMs: 1000 }
  ]
};
const dayMs = 86400000;
const toDay = timestamp => new Date(timestamp).toISOString().slice(0, 10);
const atomic = tx => ({ query: tx.query, transaction: operation => operation(tx) });

export function discoveryCronEnabled(env = process.env) {
  return env.VERCEL_ENV === 'production' && env.LAB_RESEARCH_DISCOVERY_ENABLED === '1';
}

function validatedSchedule(input) {
  const topic = typeof input?.topic === 'string' ? input.topic.trim() : '';
  if (topic.length < 3 || topic.length > 100 || /[\p{Cc}]/u.test(topic) ||
      !Number.isInteger(input?.weekday) || input.weekday < 0 || input.weekday > 6 ||
      typeof input.enabled !== 'boolean') throw new SourceInputError('Choose a topic, weekday and schedule state.');
  return { topic, weekday: input.weekday, enabled: input.enabled };
}

async function currentSettings(db, tenantId) {
  return (await db.query(`
    SELECT p.tenant_id,p.schedule_id,p.identity_id,p.topic,p.weekday,s.status,s.next_at
    FROM lab_discovery_settings p JOIN accelerate_schedules s ON s.id=p.schedule_id WHERE p.tenant_id=$1
  `, [tenantId])).rows[0] ?? null;
}

function runner(db, options) {
  return new DurableWorkflowRunner(createPostgresWorkflowStore(db), [discoveryDefinition], discoveryHandlers(db, options));
}

async function startRun(db, setting, slot, origin, key) {
  const id = 'discover-' + await artifactSha256(JSON.stringify([setting.tenant_id, origin, key]));
  const end = Date.parse(toDay(slot));
  await runner(db).start(id, discoveryDefinition.name, discoveryDefinition.version, {
    scheduleId: setting.schedule_id, origin, slot, topic: setting.topic,
    start: toDay(end - 7 * dayMs), end: toDay(end - dayMs)
  });
  await db.query(`
    INSERT INTO lab_workflow_access(workflow_id,tenant_id,identity_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING
  `, [id, setting.tenant_id, setting.identity_id]);
  return id;
}

export function discoveryScheduler(db) {
  return createPostgresScheduler(db, async (tx, run) => {
    const joined = atomic(tx);
    const setting = await currentSettings(joined, run.payload.tenantId);
    if (setting?.status === 'active' && setting.schedule_id === run.scheduleId) {
      await startRun(joined, setting, run.scheduledAt, 'scheduled', run.id);
    }
  });
}

export async function saveDiscoverySchedule(db, subject, input, now = new Date()) {
  const { topic, weekday, enabled } = validatedSchedule(input);
  return db.transaction(async tx => {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('discover:'||$1,0))", [subject.tenantId]);
    const db = atomic(tx);
    const scheduler = discoveryScheduler(db);
    const previous = await currentSettings(db, subject.tenantId);
    if (previous?.topic === topic && previous.weekday === weekday) {
      await scheduler.control(previous.schedule_id, enabled ? 'resume' : 'pause');
      return;
    }
    if (previous) await scheduler.control(previous.schedule_id, 'cancel');
    const id = 'discovery-' + crypto.randomUUID();
    await scheduler.register({
      id, startAt: now.getTime(), timing: { kind: 'cron', expression: '0 3 * * ' + weekday },
      missed: { kind: 'skip', graceMs: 3 * dayMs }, payload: { tenantId: subject.tenantId }
    });
    if (!enabled) await scheduler.control(id, 'pause');
    await tx.query(`
      INSERT INTO lab_discovery_settings(tenant_id,identity_id,schedule_id,topic,weekday)
      VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(tenant_id) DO UPDATE SET identity_id=EXCLUDED.identity_id,schedule_id=EXCLUDED.schedule_id,
      topic=EXCLUDED.topic,weekday=EXCLUDED.weekday
    `, [subject.tenantId, subject.id, id, topic, weekday]);
  });
}

export async function queueManualDiscovery(db, subject, now = new Date()) {
  return db.transaction(async tx => {
    const db = atomic(tx);
    const setting = await currentSettings(db, subject.tenantId);
    if (!setting) throw new SourceInputError('Save a discovery topic first.', 409);
    const day = Date.parse(toDay(now.getTime()));
    const monday = day - ((now.getUTCDay() + 6) % 7) * dayMs;
    return startRun(db, { ...setting, identity_id: subject.id }, monday, 'manual', [setting.schedule_id, monday]);
  });
}

async function tenantOf(db, id) {
  const { rows } = await db.query('SELECT tenant_id FROM lab_workflow_access WHERE workflow_id=$1', [id]);
  if (!rows[0]) throw Error('Missing discovery run owner');
  return rows[0].tenant_id;
}

export function discoveryHandlers(db, { load = fetchCrossref, clock = () => new Date(), scheduled = discoveryCronEnabled() } = {}) {
  return {
    async 'crossref-v1'(input, ctx) {
      const tenantId = await tenantOf(db, ctx.instanceId);
      if (input.origin === 'scheduled') {
        const settings = await currentSettings(db, tenantId);
        if (!scheduled || settings?.status !== 'active' || settings.schedule_id !== input.scheduleId) {
          return { status: 'skipped', input, items: [], retrievedAt: clock().toISOString() };
        }
      }
      const items = normalizeDiscoveryItems(await load(db, input, ctx.signal));
      return { status: 'scanned', input, items, retrievedAt: clock().toISOString() };
    },
    async 'discovery-queue-v1'(scan, ctx) {
      const tenantId = await tenantOf(db, ctx.instanceId);
      return db.transaction(async tx => {
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [ctx.instanceId]);
        const prior = (await tx.query('SELECT receipt FROM lab_discovery_notices WHERE workflow_id=$1', [ctx.instanceId])).rows[0];
        if (prior) return prior.receipt;
        const inserted = await tx.query(`
          INSERT INTO lab_discovery_candidates(tenant_id,doi,title,url,workflow_id,retrieved_at)
          SELECT $1,doi,title,url,$2,$3 FROM jsonb_to_recordset($4::jsonb) AS item(doi text,title text,url text)
          ORDER BY doi ON CONFLICT(tenant_id,doi) DO NOTHING
          RETURNING doi
        `, [tenantId, ctx.instanceId, scan.retrievedAt, JSON.stringify(scan.items)]);
        const receipt = { status: scan.status, matched: scan.items.length, queued: inserted.rowCount };
        await tx.query('INSERT INTO lab_discovery_notices(workflow_id,tenant_id,receipt) VALUES ($1,$2,$3::jsonb)',
          [ctx.instanceId, tenantId, JSON.stringify(receipt)]);
        return receipt;
      });
    }
  };
}

export async function inspectDiscovery(db, subject) {
  const settings = await currentSettings(db, subject.tenantId);
  const [runs, candidates, pending] = await Promise.all([
    db.query(`
      SELECT w.id,w.state->>'status' AS status,w.state->'input'->>'topic' AS topic,
        w.state->'input'->>'origin' AS origin,w.state->'input'->>'slot' AS slot,
        w.state->'output' AS result
      FROM lab_workflow_access a JOIN accelerate_workflows w ON w.id=a.workflow_id
      WHERE a.tenant_id=$1 AND w.state->'plan'->>'name'=$2
      ORDER BY COALESCE((SELECT max(cursor) FROM accelerate_workflow_history h WHERE h.instance_id=w.id),0) DESC LIMIT 20
    `, [subject.tenantId, discoveryDefinition.name]),
    db.query(`
      SELECT doi,title,url,workflow_id,retrieved_at,status,reason FROM lab_discovery_candidates WHERE tenant_id=$1
      ORDER BY (status='pending') DESC,retrieved_at DESC,doi LIMIT 50
    `, [subject.tenantId]),
    db.query("SELECT count(*)::int AS total FROM lab_discovery_candidates WHERE tenant_id=$1 AND status='pending'", [subject.tenantId])
  ]);
  return {
    automatic: discoveryCronEnabled() && process.env.LAB_RESEARCH_CRON_ENABLED === '1',
    settings: settings && { topic: settings.topic, weekday: settings.weekday, enabled: settings.status === 'active', nextAt: settings.next_at === null ? null : Number(settings.next_at) },
    runs: runs.rows, candidates: candidates.rows, pending: pending.rows[0].total
  };
}

export async function advanceDiscovery(db, subject, id, options) {
  if (typeof id !== 'string' || !/^discover-[a-f0-9]{64}$/.test(id)) throw new SourceInputError('Invalid discovery run.');
  const found = await db.query(`
    SELECT 1 FROM lab_workflow_access WHERE workflow_id=$1 AND tenant_id=$2
  `, [id, subject.tenantId]);
  if (!found.rowCount) throw new SourceInputError('Discovery run not found.', 404);
  const worker = runner(db, options);
  for (let i = 0; i < 3; i++) if (!await worker.tick(id)) break;
}

export async function reviewDiscoveryCandidate(db, subject, { doi, decision, reason }) {
  const explanation = typeof reason === 'string' ? reason.trim() : '';
  if (typeof doi !== 'string' || doi.length > 180 || !['accepted','dismissed'].includes(decision) ||
      !explanation || explanation.length > 500 || /\u0000/u.test(explanation)) throw new SourceInputError('Supply a review decision and reason.');
  const result = await db.query(`
    UPDATE lab_discovery_candidates SET status=$3,reason=$4,reviewer_id=$5,reviewed_at=clock_timestamp()
    WHERE tenant_id=$1 AND doi=$2 AND status='pending' RETURNING doi
  `, [subject.tenantId, doi, decision, explanation, subject.id]);
  if (!result.rowCount) throw new SourceInputError('Candidate is unavailable for review.', 409);
}
