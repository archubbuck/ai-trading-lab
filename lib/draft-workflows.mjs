import { DurableWorkflowRunner } from '@accelerate/messaging/workflows';
import { createPostgresWorkflowStore } from '@accelerate/messaging/workflows/postgres';
import { artifactSha256 } from '@accelerate/data/provenance';
import { draftPrompt } from './research-draft.mjs';
import { generateResearchDraft, researchAiConfig } from './research-ai.mjs';
import { getResearchSource, SourceInputError } from './research-sources.mjs';

export const draftDefinition = {
  name: 'research-draft', version: 1, concurrency: 1, stages: [
    { id: 'generate', kind: 'task', handler: 'draft-v1', timeoutMs: 45000, attempts: 2, retryMs: 1000 },
    { id: 'review', kind: 'approval', when: { field: 'outcome', equals: 'candidate' } }
  ]
};

export const draftGeneratePath = '/generate';
export const draftReviewPath = '/review';
const jobIdPattern = /^draft-[a-f0-9]{64}$/;
const boundedFailures = new Map([
  ['BUDGET_EXHAUSTED', 'budget-exhausted'],
  ['DUPLICATE_RESERVATION', 'attempt-recorded'],
  ['INVALID_JSON', 'invalid-draft'],
  ['SCHEMA_MISMATCH', 'invalid-draft'],
  ['OUTPUT_TOO_LARGE', 'invalid-draft'],
  ['UNEXPECTED_TOOL_CALL', 'invalid-draft']
]);

function pins(config) {
  return { promptVersion: draftPrompt.version, model: config.price.model, priceVersion: config.price.version };
}

export function draftHandlers(db, { config = researchAiConfig(), provider, clock } = {}) {
  return {
    async 'draft-v1'(input, ctx) {
      const { rows } = await db.query(
        'SELECT tenant_id AS "tenantId",identity_id AS id FROM lab_workflow_access WHERE workflow_id=$1',
        [ctx.instanceId]
      );
      const subject = rows[0];
      if (!subject) throw Error('Draft workflow ownership is missing');
      if (!config || Object.entries(pins(config)).some(([key, value]) => value !== input[key])) {
        return { outcome: 'blocked', reason: 'settings-changed' };
      }
      try {
        const draft = await generateResearchDraft(db, subject, input, { config, provider, clock, signal: ctx.signal });
        return { outcome: draft.status, draftId: draft.id };
      } catch (error) {
        if (boundedFailures.has(error?.code)) return { outcome: 'blocked', reason: boundedFailures.get(error.code) };
        if (error instanceof SourceInputError && error.status === 404) return { outcome: 'blocked', reason: 'source-unavailable' };
        throw error;
      }
    }
  };
}

function runner(db, options) {
  return new DurableWorkflowRunner(createPostgresWorkflowStore(db), [draftDefinition], draftHandlers(db, options));
}

function transactionAdapter(tx) {
  return { query: tx.query, transaction: operation => operation(tx) };
}

async function owned(db, subject, id) {
  if (!jobIdPattern.test(id ?? '')) throw new SourceInputError('Invalid draft job.');
  const { rows } = await db.query(`
    SELECT a.identity_id AS submitter,w.state,e.decision,e.reason,e.created_at AS reviewed_at
    FROM lab_workflow_access a JOIN accelerate_workflows w ON w.id=a.workflow_id
    LEFT JOIN lab_research_draft_reviews e ON e.workflow_id=w.id
    WHERE a.workflow_id=$1 AND a.tenant_id=$2 AND w.state->'plan'->>'name'=$3
  `, [id, subject.tenantId, draftDefinition.name]);
  return rows[0];
}

function summary({ state, submitter, decision, reason, reviewed_at }, subject) {
  const outcome = state.steps[draftGeneratePath].output;
  const status = decision ?? (state.reason === 'cancelled' ? 'cancelled'
    : state.steps[draftReviewPath].phase === 'approval' ? 'awaiting-review'
      : state.status === 'completed' && outcome?.outcome !== 'candidate' ? outcome.outcome : state.status);
  return {
    id: state.id, sourceId: state.input.id, passageIndex: state.input.passageIndex, status,
    blockage: status === 'blocked' ? outcome.reason : null,
    review: decision ? { decision, reason, at: reviewed_at } : null,
    canReview: status === 'awaiting-review' && submitter !== subject.id,
    canAdvance: state.status === 'unwinding' || status === 'running',
    canCancel: state.status === 'running' && submitter === subject.id && !decision
  };
}

export async function submitDraftJob(db, subject, input, config = researchAiConfig()) {
  if (!config) throw new SourceInputError('AI research is disabled.', 503);
  const { id, passageIndex } = input ?? {};
  if (!Number.isInteger(passageIndex) || passageIndex < 0 || passageIndex > 99) throw new SourceInputError('Select a valid passage.');
  const source = await getResearchSource(db, subject, id);
  if (!source?.passages[passageIndex]) throw new SourceInputError('Source passage not found.', 404);
  const payload = { id, passageIndex, ...pins(config) };
  const jobId = 'draft-' + await artifactSha256(JSON.stringify([subject.tenantId, payload]));
  return db.transaction(async tx => {
    const scoped = transactionAdapter(tx);
    await runner(scoped).start(jobId, draftDefinition.name, draftDefinition.version, payload);
    await tx.query('INSERT INTO lab_workflow_access(workflow_id,tenant_id,identity_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [jobId, subject.tenantId, subject.id]);
    const job = await owned(scoped, subject, jobId);
    if (!job) throw Error('Draft workflow ownership conflict');
    return summary(job, subject);
  });
}

export async function listDraftJobs(db, subject) {
  const { rows } = await db.query(`
    SELECT a.identity_id AS submitter,w.state,e.decision,e.reason,e.created_at AS reviewed_at
    FROM lab_workflow_access a JOIN accelerate_workflows w ON w.id=a.workflow_id
    LEFT JOIN lab_research_draft_reviews e ON e.workflow_id=w.id
    WHERE a.tenant_id=$1 AND w.state->'plan'->>'name'=$2
    ORDER BY (SELECT max(cursor) FROM accelerate_workflow_history WHERE instance_id=w.id) DESC LIMIT 30
  `, [subject.tenantId, draftDefinition.name]);
  return rows.map(row => summary(row, subject));
}

export async function readDraftJob(db, subject, id) {
  const row = await owned(db, subject, id);
  if (!row) return null;
  const job = summary(row, subject);
  const draftId = job.status !== 'cancelled' && row.state.steps[draftGeneratePath].output?.draftId;
  if (draftId) {
    const draft = await db.query('SELECT result FROM lab_research_drafts WHERE id=$1 AND tenant_id=$2', [draftId, subject.tenantId]);
    job.draft = draft.rows[0]?.result ?? null;
  }
  job.history = await runner(db).history(id);
  return job;
}

export async function advanceDraftJob(db, subject, id, options) {
  if (!await owned(db, subject, id)) return null;
  const worker = runner(db, options);
  // The second tick opens or finalizes the approval gate. Concurrent workers
  // can safely race; the SDK lease only permits one generation claim.
  await worker.tick(id);
  await worker.tick(id);
  return readDraftJob(db, subject, id);
}

export async function cancelDraftJob(db, subject, id) {
  await db.transaction(async tx => {
    const scoped = transactionAdapter(tx);
    const row = await owned(scoped, subject, id);
    if (!row) throw new SourceInputError('Draft job not found.', 404);
    if (row.submitter !== subject.id) throw new SourceInputError('Only the requester can cancel.', 403);
    if (row.decision) throw new SourceInputError('A reviewed draft cannot be cancelled.', 409);
    const worker = runner(scoped);
    // Serialize cancellation with review before deciding whether it can proceed.
    const { rows } = await tx.query('SELECT state FROM accelerate_workflows WHERE id=$1 FOR UPDATE', [id]);
    if (rows[0].state.steps[draftReviewPath].phase === 'done') throw new SourceInputError('A reviewed draft cannot be cancelled.', 409);
    if (!await worker.cancel(id)) throw new SourceInputError('This draft job can no longer be cancelled.', 409);
  });
  await runner(db).tick(id);
  return readDraftJob(db, subject, id);
}

export async function reviewDraftJob(db, subject, id, decision, explanation) {
  const reason = typeof explanation === 'string' ? explanation.trim() : '';
  if (!['approved', 'rejected'].includes(decision) || !reason || reason.length > 500 || /\u0000/.test(reason)) {
    throw new SourceInputError('A decision and a review reason are required.');
  }
  await db.transaction(async tx => {
    const scoped = transactionAdapter(tx);
    const row = await owned(scoped, subject, id);
    if (!row) throw new SourceInputError('Draft job not found.', 404);
    if (row.submitter === subject.id) throw new SourceInputError('Another reviewer must make the decision.', 403);
    const worker = runner(scoped);
    const draftId = row.state.steps[draftGeneratePath].output?.draftId;
    if (!draftId || !await worker.approve(id, draftReviewPath, decision === 'approved')) {
      throw new SourceInputError('This draft is not waiting for review.', 409);
    }
    await tx.query(`
      INSERT INTO lab_research_draft_reviews(workflow_id,tenant_id,draft_id,reviewer_id,decision,reason)
      VALUES ($1,$2,$3,$4,$5,$6)
    `, [id, subject.tenantId, draftId, subject.id, decision, reason]);
  });
  await runner(db).tick(id);
  return readDraftJob(db, subject, id);
}
