import { ModelGateway } from '@accelerate/ai/gateway';
import { generateStructured } from '@accelerate/ai/structured';
import { createBudgetedModelProvider, priceUsage } from '@accelerate/ai/usage/budgets';
import { createPostgresUsageBudgetStore } from '@accelerate/ai/usage/postgres';
import { artifactSha256 } from '@accelerate/data/provenance';
import { draftFormat, draftPrompt, draftRequest, draftSchema } from './research-draft.mjs';
import { getResearchSource, SourceInputError } from './research-sources.mjs';

const openAiUrl = 'https://api.openai.com/v1/chat/completions';
const model = 'gpt-4.1-mini-2025-04-14';
export const draftBudgetScope = 'research-ai';
export const monthlyDraftBudgetId = date => draftBudgetScope + ':' + date.toISOString().slice(0, 7);

export function researchAiConfig(env = process.env) {
  if (env.VERCEL_ENV !== 'production' || env.LAB_RESEARCH_AI_ENABLED !== '1' || !env.LAB_RESEARCH_OPENAI_KEY) return null;
  const input = env.LAB_RESEARCH_AI_INPUT_MICROS_PER_MILLION;
  const output = env.LAB_RESEARCH_AI_OUTPUT_MICROS_PER_MILLION;
  const version = env.LAB_RESEARCH_AI_PRICE_VERSION;
  if (![input, output].every(rate => /^[1-9]\d{0,11}$/.test(rate ?? '')) ||
      !/^[a-zA-Z0-9._-]{1,60}$/.test(version ?? '')) return null;
  return {
    key: env.LAB_RESEARCH_OPENAI_KEY,
    price: { provider: 'openai', model, version, inputMicrosPerMillion: BigInt(input), outputMicrosPerMillion: BigInt(output) }
  };
}

export function budgetedDraftGateway({ provider, store, price, runId, now = () => new Date() }) {
  let attempt = 0;
  const wrapped = createBudgetedModelProvider(provider, {
    store, now,
    plan(request) {
      const inputTokens = 512 + Buffer.byteLength(JSON.stringify(request.messages), 'utf8');
      const outputTokens = request.maxOutputTokens;
      if (inputTokens > 24000 || outputTokens !== 512 || request.tools?.length) throw Error('Draft request exceeds generation bounds');
      return {
        id: runId + ':' + ++attempt, budgetIds: [monthlyDraftBudgetId(now())],
        upperBound: { inputTokens, outputTokens }, price, reservationTtlMs: 10 * 60_000
      };
    }
  });
  return new ModelGateway(new Map([['research-draft', [{ provider: wrapped, model: price.model }]]]));
}

function concreteProvider(key) {
  return {
    async generate(request) {
      const response = await fetch(openAiUrl, {
        method: 'POST', redirect: 'error', cache: 'no-store',
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
        signal: request.signal,
        body: JSON.stringify({
          model: request.model, messages: request.messages, max_completion_tokens: request.maxOutputTokens, temperature: 0,
          response_format: { type: 'json_object' }, store: false
        })
      });
      if (!response.ok) throw Error('Research model unavailable');
      const body = await response.json();
      const choice = body.choices?.[0];
      const usage = body.usage && { inputTokens: body.usage.prompt_tokens, outputTokens: body.usage.completion_tokens };
      return { content: typeof choice?.message?.content === 'string' ? choice.message.content : '',
        toolCalls: choice?.message?.tool_calls, usage };
    }
  };
}

export async function generateResearchDraft(db, subject, { id, passageIndex }, {
  config = researchAiConfig(), provider, clock = () => new Date(), signal
} = {}) {
  if (!config) throw new SourceInputError('AI research is disabled or missing pricing configuration.', 503);
  if (!Number.isInteger(passageIndex) || passageIndex < 0 || passageIndex >= 100) throw new SourceInputError('Select a valid passage.');
  const document = await getResearchSource(db, subject, id);
  const passage = document?.passages[passageIndex];
  if (!passage) throw new SourceInputError('Source passage not found.', 404);
  const runId = await artifactSha256(JSON.stringify([subject.tenantId, id, passageIndex, draftPrompt.id, draftPrompt.version, config.price.model]));
  const existing = await db.query('SELECT result FROM lab_research_drafts WHERE id=$1 AND tenant_id=$2',[runId, subject.tenantId]);
  if (existing.rows.length) return existing.rows[0].result;

  const store = createPostgresUsageBudgetStore(db);
  const gateway = budgetedDraftGateway({ provider: provider ?? concreteProvider(config.key), store, price: config.price, runId, now: clock });
  const deadline = AbortSignal.timeout(38_000);
  const request = draftRequest(passage, signal ? AbortSignal.any([signal, deadline]) : deadline);
  const output = await generateStructured(gateway, request, {
    schema: draftSchema(passage), output: draftFormat, maxRepairs: 1, maxOutputChars: 1500,
    estimateCostMicros: usage => priceUsage(usage, config.price)
  });
  const result = {
    id: runId, ...output.data, source: { id, passageIndex, rawSha256: document.rawSha256, textSha256: document.textSha256 },
    prompt: { id: draftPrompt.id, version: draftPrompt.version }, schemaVersion: output.schemaVersion,
    model: config.price.model, priceVersion: config.price.version, attemptCount: output.attempts.length,
    reportedCostMicros: output.estimatedCostMicros.toString(), attemptsWithoutUsage: output.attemptsWithoutUsage
  };
  await db.query('INSERT INTO lab_research_drafts(id,tenant_id,result) VALUES ($1,$2,$3::jsonb)',[runId,subject.tenantId,JSON.stringify(result)]);
  return result;
}
