import { describe, expect, it } from 'vitest';
import { WarpGraphAdapter } from '../../src/infrastructure/adapters/WarpGraphAdapter.js';
import {
  createObservedGraphProjection,
  createObservedGraphProjectionFromGraph,
} from '../../src/infrastructure/ObservedGraphProjection.js';

const questId = 'task:exports';
const criterionId = 'criterion:exports';
const policyId = 'policy:strict';

async function readDetail(count: number, missingId?: string, omitTime = false) {
  const evidenceIds = Array.from({ length: count }, (_, i) => `evidence:run-${i}`);
  const port = new WarpGraphAdapter(`covered-detail-${count}`, 'fixture', 'writer.test');
  const graph = await port.getGraph();
  await graph.patch(p => {
    p.addNode(questId)
      .setProperty(questId, 'type', 'task')
      .setProperty(questId, 'title', 'Export orders')
      .setProperty(questId, 'status', 'READY')
      .setProperty(questId, 'hours', 1)
      .addNode('campaign:orders')
      .setProperty('campaign:orders', 'type', 'campaign')
      .setProperty('campaign:orders', 'title', 'Order handling')
      .addEdge(questId, 'campaign:orders', 'belongs-to')
      .addNode(policyId)
      .setProperty(policyId, 'type', 'policy')
      .setProperty(policyId, 'coverage_threshold', 1)
      .addEdge(policyId, 'campaign:orders', 'governs')
      .addNode('req:exports')
      .setProperty('req:exports', 'type', 'requirement')
      .setProperty('req:exports', 'description', 'Export every order')
      .setProperty('req:exports', 'kind', 'functional')
      .setProperty('req:exports', 'priority', 'must')
      .addEdge(questId, 'req:exports', 'implements')
      .addNode(criterionId)
      .setProperty(criterionId, 'type', 'criterion')
      .setProperty(criterionId, 'description', 'All orders are present')
      .setProperty(criterionId, 'verifiable', true)
      .addEdge('req:exports', criterionId, 'has-criterion');
    for (const [i, id] of evidenceIds.entries()) {
      p.addNode(id)
        .setProperty(id, 'type', 'evidence')
        .setProperty(id, 'kind', 'test')
        .setProperty(id, 'result', 'pass')
        .setProperty(id, 'produced_by', 'agent.tests')
        .addEdge(id, criterionId, 'verifies');
      if (!omitTime) p.setProperty(id, 'produced_at', 1000 + i);
    }
  });

  const original = createObservedGraphProjection(port);
  const legacy = (await original.fetchEntityDetail(questId))?.questDetail;
  // Keep the verifies edge intact even when the observer cannot read its source.
  const observed = original.graph;
  const projection = createObservedGraphProjectionFromGraph({
    ...observed,
    getNodeProps: async id => id === missingId ? null : observed.getNodeProps(id),
  }, {
    syncCoverage: false,
    coverage: id => id === questId ? {
      questId,
      readIdentity: { accessorId: 'system', role: 'agent' },
      policy: { id: policyId, provenance: 'fixture:orders' },
      requirements: [{ id: 'req:exports', criteria: [{ id: criterionId, evidenceIds }] }],
    } : null,
  });
  const detail = (await projection.fetchEntityDetail(questId))?.questDetail;
  return { legacy, detail };
}

describe('Covered quest detail', () => {
  it('includes governance when the policy fits exactly at the 100-node boundary', async () => {
    const { detail } = await readDetail(96);
    expect(detail?.coverage?.verdict).toBe('SATISFIED');
    expect(detail?.quest.computedCompletion?.policyId).toBe(policyId);
  });

  it('withholds completion when 97 passing observations crowd out the governing policy', async () => {
    const { legacy, detail } = await readDetail(97);
    expect(legacy?.coverage).toBeUndefined();
    expect(legacy?.quest.computedCompletion?.verdict).toBe('SATISFIED');
    expect(detail?.evidence).toHaveLength(97);
    expect(detail?.policies.map(p => p.id)).toEqual([policyId]);
    expect(detail?.coverage).toMatchObject({ verdict: 'INSUFFICIENT_EVIDENCE', observedFailureIds: [] });
    expect(detail?.quest.computedCompletion).toBeUndefined();
  });

  it('does not let a missing source timestamp acquire ordering authority', async () => {
    const { detail } = await readDetail(1, undefined, true);
    expect(detail?.coverage).toMatchObject({
      verdict: 'INSUFFICIENT_EVIDENCE', gaps: ['input_gap'], completeness: 'complete',
    });
    expect(detail?.coverage?.legacyVerdict).toBeUndefined();
  });

  it('withholds completion when the reader skips a linked evidence node below the cap', async () => {
    const { detail } = await readDetail(2, 'evidence:run-1');
    expect(detail?.criteria[0]?.evidenceIds).toHaveLength(2);
    expect(detail?.evidence.map(e => e.id)).toEqual(['evidence:run-0']);
    expect(detail?.coverage?.verdict).toBe('INSUFFICIENT_EVIDENCE');
    expect(detail?.quest.computedCompletion).toBeUndefined();
  });
});
