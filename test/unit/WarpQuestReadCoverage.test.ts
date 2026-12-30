import { describe, expect, it, vi } from 'vitest';
import { Criterion } from '../../src/domain/entities/Criterion.js';
import { Evidence } from '../../src/domain/entities/Evidence.js';
import { Quest } from '../../src/domain/entities/Quest.js';
import { Requirement } from '../../src/domain/entities/Requirement.js';
import { QuestCompletionEvaluator } from '../../src/domain/services/QuestCompletionEvaluator.js';
import { WarpQuestReadAdapter } from '../../src/infrastructure/warp/optics/WarpQuestReadAdapter.js';
import type { GraphPort } from '../../src/ports/GraphPort.js';
import type { QuestCone } from '../../src/ports/QuestReadPort.js';

const quest = new Quest({
  id: 'task:orders', type: 'task', title: 'Export orders', status: 'IN_PROGRESS', hours: 1,
});
const requirement = new Requirement({
  id: 'req:orders', description: 'Export the recorded orders', kind: 'functional', priority: 'must',
});
const criterion = new Criterion({
  id: 'criterion:orders', description: 'API returns orders in input order', verifiable: true,
});
const identity = { accessorId: 'system', role: 'agent' } as const;
const evaluator = new QuestCompletionEvaluator();

// Pin the legacy budget. The quest, requirement and criterion each cost one node.
const evidenceLimit = 100 - 3;

function result(id: number, outcome: 'pass' | 'fail', time = id): Evidence {
  return new Evidence({
    id: `evidence:${id}`, kind: 'test', result: outcome, producedAt: time * 1000, producedBy: 'agent:fixture',
  });
}

const passes = Array.from({ length: evidenceLimit }, (_, i) => result(i + 1, 'pass'));
const failure = result(evidenceLimit + 1, 'fail');

// Build the independent evaluator input directly from the entire inventory.
function fullCone(evidence: Evidence[]): QuestCone {
  return { quest, requirements: [{ requirement, criteria: [{ criterion, evidence }] }], policies: [] };
}

// Control neighbor enumeration without assuming a particular Git storage order.
async function read(evidence: Evidence[], governed = false) {
  const nodes = new Map<string, object>([
    [quest.id, quest], [requirement.id, requirement], [criterion.id, criterion],
  ]);
  const edges = [
    { from: quest.id, to: requirement.id, label: 'implements' },
    { from: requirement.id, to: criterion.id, label: 'has-criterion' },
  ];
  for (const ev of evidence) {
    nodes.set(ev.id, { kind: ev.kind, result: ev.result, produced_at: ev.producedAt, produced_by: ev.producedBy });
    edges.push({ from: ev.id, to: criterion.id, label: 'verifies' });
  }
  if (governed) {
    nodes.set('campaign:orders', { type: 'campaign' });
    nodes.set('policy:orders', { type: 'policy', require_all_criteria: true });
    edges.push({ from: quest.id, to: 'campaign:orders', label: 'belongs-to' });
    edges.push({ from: 'policy:orders', to: 'campaign:orders', label: 'governs' });
  }

  const reader = {
    async getNodeProps(id: string) { return nodes.get(id); },
    async neighbors(id: string, direction: 'outgoing' | 'incoming', label: string) {
      const outgoing = direction === 'outgoing';
      return edges
        .filter(edge => edge.label === label && (outgoing ? edge.from : edge.to) === id)
        .map(edge => ({ label, nodeId: outgoing ? edge.to : edge.from }));
    },
  };
  const graphPort: GraphPort = {
    getGraph: vi.fn().mockResolvedValue({ worldline: () => reader }),
    reset() { /* No cached state. */ },
  };
  const envelope = await new WarpQuestReadAdapter(graphPort, identity).getQuestCone(quest.id);
  if (!envelope) throw new Error('Missing fixture quest');
  return envelope;
}

describe('WarpQuestReadAdapter coverage and legacy value-only completion', () => {
  it('satisfies every criterion with exactly 97 passes and a complete read', async () => {
    const read97 = await read(passes);
    expect(read97).toEqual({
      value: fullCone(passes), completeness: 'complete', cursor: null, readIdentity: identity,
    });
    expect(evaluator.evaluate(read97.value)).toMatchObject({ verdict: 'SATISFIED', complete: true });
  });

  it('loses the newer failure only in the last of all 98 traversal positions', async () => {
    for (let position = 0; position <= evidenceLimit; position++) {
      const ordered = passes.toSpliced(position, 0, failure);
      const bounded = await read(ordered);
      const context = `failure at position ${position + 1}`;
      expect(bounded, context).toEqual({
        value: fullCone(ordered.slice(0, evidenceLimit)),
        completeness: 'truncated', cursor: null, readIdentity: identity,
      });
      expect(evaluator.evaluate(fullCone(ordered)), context).toMatchObject({
        verdict: 'FAILED', complete: false, failingCriterionIds: [criterion.id],
      });
      const omitted = position === evidenceLimit;
      expect(evaluator.evaluate(bounded.value), context).toMatchObject({
        verdict: omitted ? 'SATISFIED' : 'FAILED', complete: omitted,
      });
    }
  });

  it('returns identical truncated envelopes for opposite full verdicts in either direction', async () => {
    const unseenFailure = [...passes, failure];
    const unseenPass = [...passes, result(evidenceLimit + 1, 'pass')];
    expect(await read(unseenFailure)).toEqual(await read(unseenPass));
    expect(evaluator.evaluate(fullCone(unseenFailure)).verdict).toBe('FAILED');
    expect(evaluator.evaluate(fullCone(unseenPass)).verdict).toBe('SATISFIED');

    const failureFirst = [failure, ...passes];
    const recovery = [failure, ...passes.slice(0, -1), result(evidenceLimit, 'pass', evidenceLimit + 2)];
    expect(await read(failureFirst)).toEqual(await read(recovery));
    expect(evaluator.evaluate(fullCone(failureFirst)).verdict).toBe('FAILED');
    expect(evaluator.evaluate(fullCone(recovery)).verdict).toBe('SATISFIED');
  });

  it('reads a policy in the last slot and reports truncation when all slots went to evidence', async () => {
    const fits = await read(passes.slice(0, -1), true);
    expect(fits.completeness).toBe('complete');
    expect(evaluator.evaluate(fits.value).policyId).toBe('policy:orders');

    const omitted = await read(passes, true);
    expect(omitted.completeness).toBe('truncated');
    expect(omitted.cursor).toBeNull();
    expect(omitted.value).toEqual((await read(passes)).value);
    expect(omitted.value.policies).toEqual([]);
  });
});
