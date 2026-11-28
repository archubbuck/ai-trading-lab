import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, assertEvaluation } from '@accelerate/ai/evaluation';
import { parseStructured } from '@accelerate/ai/structured';
import { draftRequest, draftSchema } from '../lib/research-draft.mjs';
import { researchAiConfig } from '../lib/research-ai.mjs';

test('deterministic extraction evaluation requires accurate findings and exact source provenance', async () => {
  const passage = { start: 25, text: 'The authors observed a decline in overnight volatility after earnings.' };
  const quote = 'a decline in overnight volatility';
  const hypothesis = 'Overnight volatility is lower after earnings in the studied sample.';
  const fixture = [
    { id: 'grounded', model: { status: 'candidate', hypothesis, quote }, expected: { status: 'candidate', hypothesis,
      citation: { quote, start: 46, end: 79 } } },
    { id: 'invented-evidence', model: { status: 'candidate', hypothesis, quote: 'an increase in overnight volatility' } },
    { id: 'invalid-schema', model: { status: 'candidate', hypothesis, quote, confidence: 100 } },
    { id: 'insufficient', model: { status: 'insufficient', hypothesis: '', quote: '' }, expected: { status: 'insufficient' } }
  ];
  const provider = {
    async generate(request) {
      assert.equal(request.tools, undefined);
      const example = fixture.find(example => example.id === request.model);
      return { content: JSON.stringify(example.model) };
    }
  };
  const results = await evaluate(provider, fixture.map(({ id, expected }) => ({
    id, request: { ...draftRequest(passage), model: id },
    score(response) {
      if (!expected) {
        assert.throws(() => parseStructured(response, draftSchema(passage)));
        return 1;
      }
      assert.deepEqual(parseStructured(response, draftSchema(passage)), expected);
      return 1;
    }
  })));
  assertEvaluation(results, 1);
});

test('AI drafting fails closed without explicit production configuration and positive dated prices', () => {
  const env = { VERCEL_ENV: 'production', LAB_RESEARCH_AI_ENABLED: '1', LAB_RESEARCH_OPENAI_KEY: 'fixture',
    LAB_RESEARCH_AI_PRICE_VERSION: 'fixture-1', LAB_RESEARCH_AI_INPUT_MICROS_PER_MILLION: '100',
    LAB_RESEARCH_AI_OUTPUT_MICROS_PER_MILLION: '200' };
  assert.equal(researchAiConfig({}), null);
  assert.equal(researchAiConfig({ ...env, VERCEL_ENV: 'preview' }), null);
  assert.equal(researchAiConfig({ ...env, LAB_RESEARCH_AI_ENABLED: '0' }), null);
  assert.equal(researchAiConfig({ ...env, LAB_RESEARCH_AI_OUTPUT_MICROS_PER_MILLION: '0' }), null);
  assert.equal(researchAiConfig(env).price.outputMicrosPerMillion, 200n);
});
