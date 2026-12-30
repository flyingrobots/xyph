import { describe, it, expect, expectTypeOf } from 'vitest';
import { projectQuestCoverage, type QuestCoverageScope } from '../../src/domain/services/QuestCoverage.js';
import { Quest } from '../../src/domain/entities/Quest.js';
import { Evidence } from '../../src/domain/entities/Evidence.js';
import { Criterion } from '../../src/domain/entities/Criterion.js';
import { Requirement } from '../../src/domain/entities/Requirement.js';
import { Policy } from '../../src/domain/entities/Policy.js';
import type { QuestCone } from '../../src/ports/QuestReadPort.js';
import type { BoundedRead } from '../../src/ports/ReadTypes.js';

const quest = new Quest({ id: 'task:orders', title: 'Export orders', type: 'task', status: 'IN_PROGRESS', hours: 1 });
const requirement = new Requirement({ id: 'req:orders', description: 'Preserve orders', kind: 'functional', priority: 'must' });
const criterion = new Criterion({ id: 'criterion:order', description: 'Orders keep their order', verifiable: true });
const readIdentity = { accessorId: 'agent.example', role: 'agent' } as const;
const passes = Array.from({ length: 97 }, (_, i) => new Evidence({
  id: `evidence:pass-${i}`, kind: 'test', result: 'pass', producedAt: i + 1, producedBy: 'agent.example',
}));
const failure = new Evidence({
  id: 'evidence:failure', kind: 'test', result: 'fail', producedAt: 98, producedBy: 'agent.example',
});

function expected(evidence: Evidence[]): QuestCoverageScope {
  return {
    questId: quest.id, readIdentity, policy: { id: null, provenance: 'fixture:ungoverned' },
    requirements: [{ id: requirement.id, criteria: [{ id: criterion.id, evidenceIds: evidence.map(e => e.id) }] }],
  };
}

function read(evidence: Evidence[], completeness: 'complete' | 'truncated' = 'complete'): BoundedRead<QuestCone> {
  return { readIdentity, completeness, cursor: null,
    value: { quest, requirements: [{ requirement, criteria: [{ criterion, evidence }] }], policies: [] } };
}

describe('advisory quest coverage', () => {
  it('requires a bounded envelope, including for complete observations', () => {
    expectTypeOf<QuestCone>().not.toMatchTypeOf<NonNullable<Parameters<typeof projectQuestCoverage>[1]>>();
    const all = [...passes, failure];
    expect(projectQuestCoverage(quest.id, read(passes), expected(passes)).verdict).toBe('SATISFIED');
    expect(projectQuestCoverage(quest.id, read(all), expected(all)).verdict).toBe('FAILED');
    const scope = expected(all);
    for (const [values, observedFailureIds] of [
      [passes, []], [[failure, ...passes.slice(1)], [failure.id]],
    ] as const) {
      expect(projectQuestCoverage(quest.id, read([...values], 'truncated'), scope)).toMatchObject({
        verdict: 'INSUFFICIENT_EVIDENCE', completeness: 'truncated', cursor: null, observedFailureIds,
        gaps: expect.arrayContaining(['truncated']),
      });
    }
  });

  it('requires an independent inventory even with a complete traversal', () => {
    const scope = expected(passes);
    const full = read(passes);
    expect(projectQuestCoverage(quest.id, full, null).verdict).toBe('INSUFFICIENT_EVIDENCE');
    expect(projectQuestCoverage(quest.id, null, scope).verdict).toBe('INSUFFICIENT_EVIDENCE');
    expect(projectQuestCoverage(quest.id, { ...full, cursor: 'page2' }, scope).verdict).toBe('INSUFFICIENT_EVIDENCE');
    expect(projectQuestCoverage(quest.id, read(passes.slice(1)), scope).verdict).toBe('INSUFFICIENT_EVIDENCE');
    expect(projectQuestCoverage(quest.id, read(passes.toReversed()), scope).verdict).toBe('SATISFIED');
    expect(projectQuestCoverage(quest.id, read([...passes, ...passes]), scope).verdict).toBe('INSUFFICIENT_EVIDENCE');
    expect(projectQuestCoverage(quest.id, full, { ...scope, policy: { id: null, provenance: '' } }).verdict)
      .toBe('INSUFFICIENT_EVIDENCE');
    full.value.policies.push(new Policy({ id: 'policy:unexpected' }));
    expect(projectQuestCoverage(quest.id, full, scope).verdict).toBe('INSUFFICIENT_EVIDENCE');
  });

  it('does not disclose failures from another identity or quest', () => {
    const scope = expected([failure]);
    const other = { ...scope, readIdentity: { ...readIdentity, accessorId: 'agent.other' } };
    for (const result of [
      projectQuestCoverage('task:other', read([failure]), scope),
      projectQuestCoverage(quest.id, read([failure]), other),
    ]) {
      expect(result).toMatchObject({ verdict: 'INSUFFICIENT_EVIDENCE', observedFailureIds: [] });
    }
  });
});
