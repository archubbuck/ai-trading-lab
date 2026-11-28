import test from 'node:test';
import assert from 'node:assert/strict';
import {strategySpecs,pinStrategies,assertStrategyPins,canTransition} from '../lib/strategy-specs.mjs';
test('specifications and nested parameters are immutable',()=>{assert.ok(strategySpecs.every(s=>Object.isFrozen(s)&&Object.isFrozen(s.parameters)&&Object.isFrozen(s.evidence)));assert.throws(()=>{strategySpecs[0].parameters.relativeSessions=99},TypeError)});
test('strategy pins include the control and reject unavailable versions',()=>{const pins=pinStrategies(['momentum']);assert.deepEqual(pins,{momentum:'1.0.0',benchmark:'1.0.0'});assert.doesNotThrow(()=>assertStrategyPins(pins,['momentum']));assert.throws(()=>assertStrategyPins({...pins,momentum:'9.0.0'},['momentum']));assert.throws(()=>pinStrategies(['unknown']))});
test('lifecycle cannot bypass validation or reopen rejected strategies',()=>{assert.equal(canTransition('candidate','approved'),false);assert.equal(canTransition('candidate','validated'),true);assert.equal(canTransition('validated','approved'),true);assert.equal(canTransition('rejected','candidate'),false);assert.equal(canTransition('retired','approved'),false)});
