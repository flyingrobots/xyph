import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Quest } from '../../src/domain/entities/Quest.js';
import type { GraphSnapshot } from '../../src/domain/models/dashboard.js';
import type { GraphPort } from '../../src/ports/GraphPort.js';
import type { RoadmapQueryPort } from '../../src/ports/RoadmapPort.js';
import { makeSnapshot, campaign, intent, quest, review, submission } from '../helpers/snapshot.js';
import { makeObservationSessionDouble } from '../helpers/observation.js';
import { AgentBriefingService } from '../../src/domain/services/AgentBriefingService.js';
import { QuestCompletionEvaluator } from '../../src/domain/services/QuestCompletionEvaluator.js';
import type { QuestCoverageProfile } from '../../src/domain/services/QuestCoverage.js';
import type { QuestReadPort, QuestCone } from '../../src/ports/QuestReadPort.js';
import { Requirement } from '../../src/domain/entities/Requirement.js';
import { Criterion } from '../../src/domain/entities/Criterion.js';
import { Evidence } from '../../src/domain/entities/Evidence.js';
import { Policy } from '../../src/domain/entities/Policy.js';

function makeQuestReadPortDouble(conesByQuestId: Record<string, QuestCone> = {}): QuestReadPort {
  return {
    getQuestCone: vi.fn(async (questId: string) => {
      const cone = conesByQuestId[questId];
      if (!cone) return null;
      return {
        value: cone,
        completeness: 'complete',
        cursor: null,
        readIdentity: { accessorId: 'test', role: 'agent' },
      };
    }),
  };
}

function makeGraphWithHandoffs(noteNodes: { id: string; props: Record<string, unknown> }[], outgoing: Record<string, { nodeId: string; label: string }[]> = {}): GraphPort {
  const graph = {
    query: vi.fn(() => ({
      match: vi.fn(() => ({
        select: vi.fn(() => ({
          run: vi.fn(async () => ({ nodes: noteNodes })),
        })),
      })),
    })),
    neighbors: vi.fn(async (id: string) => outgoing[id] ?? []),
  };
  return {
    getGraph: vi.fn(async () => graph),
    reset: vi.fn(),
  };
}

function makeQuestEntity(overrides?: Partial<ConstructorParameters<typeof Quest>[0]>): Quest {
  return new Quest({
    id: 'task:AGT-001',
    title: 'Agent native quest',
    status: 'READY',
    hours: 2,
    description: 'Quest is ready for the agent-native protocol.',
    type: 'task',
    ...overrides,
  });
}

function makeRoadmap(
  quests: Quest[],
  outgoingByNode: Record<string, { to: string; type: string }[]> = {},
  incomingByNode: Record<string, { from: string; type: string }[]> = {},
): RoadmapQueryPort {
  const byId = new Map(quests.map((quest) => [quest.id, quest] as const));
  return {
    getQuests: vi.fn().mockResolvedValue(quests),
    getQuest: vi.fn(async (id: string) => byId.get(id) ?? null),
    getOutgoingEdges: vi.fn(async (nodeId: string) => outgoingByNode[nodeId] ?? []),
    getIncomingEdges: vi.fn(async (nodeId: string) => incomingByNode[nodeId] ?? []),
  };
}

function makeDoctor(
  overrides?: Partial<{
    diagnostics: unknown[];
    summary: Record<string, unknown>;
    prescriptions: unknown[];
    blocking: boolean;
    healthy: boolean;
    status: string;
  }>,
) {
  return {
    run: vi.fn().mockResolvedValue({
      status: overrides?.status ?? 'ok',
      healthy: overrides?.healthy ?? true,
      blocking: overrides?.blocking ?? false,
      asOf: 1,
      graphMeta: null,
      auditedStatuses: ['PLANNED', 'READY'],
      counts: {
        campaigns: 0,
        quests: 0,
        intents: 0,
        scrolls: 0,
        approvals: 0,
        submissions: 0,
        patchsets: 0,
        reviews: 0,
        decisions: 0,
        stories: 0,
        requirements: 0,
        criteria: 0,
        evidence: 0,
        policies: 0,
        constraints: 0,
        assumptions: 0,
        risks: 0,
        spikes: 0,
        suggestions: 0,
        documents: 0,
        comments: 0,
      },
      summary: {
        issueCount: 0,
        blockingIssueCount: 0,
        errorCount: 0,
        warningCount: 0,
        danglingEdges: 0,
        orphanNodes: 0,
        readinessGaps: 0,
        sovereigntyViolations: 0,
        governedCompletionGaps: 0,
        topRemediationBuckets: [],
        ...(overrides?.summary ?? {}),
      },
      issues: [],
      prescriptions: overrides?.prescriptions ?? [],
      diagnostics: overrides?.diagnostics ?? [],
    }),
  };
}

function makeOperationalReadPortDouble(
  snapshot: GraphSnapshot,
  opts?: {
    caseNodes?: { id: string; props: Record<string, unknown> }[];
    noteNodes?: { id: string; props: Record<string, unknown> }[];
    outgoing?: Record<string, { nodeId: string; label: string }[]>;
    fetchEntityDetail?: ReturnType<typeof vi.fn>;
  },
) {
  const caseNodes = opts?.caseNodes ?? [];
  const noteNodes = opts?.noteNodes ?? [];
  const outgoing = opts?.outgoing ?? {};
  const fetchEntityDetail = opts?.fetchEntityDetail ?? vi.fn();
  const session = makeObservationSessionDouble(snapshot, {
    extraNodesByPattern: {
      'case:*': caseNodes,
      'note:*': noteNodes,
    },
    outgoing,
    fetchEntityDetail,
  });
  const port = {
    openSession: vi.fn().mockResolvedValue(session),
    openOperationalSession: vi.fn().mockResolvedValue(session),
  };
  return { port, session, fetchEntityDetail };
}

describe('AgentBriefingService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('builds session briefing data from assignments, frontier, review queue, and graph meta', async () => {
    const snapshot = makeSnapshot({
      quests: [
        quest({
          id: 'task:AGT-001',
          title: 'Assigned ready quest',
          status: 'READY',
          hours: 2,
          description: 'Assigned ready quest',
          taskKind: 'delivery',
          assignedTo: 'agent.hal',
          campaignId: 'campaign:TRACE',
          intentId: 'intent:TRACE',
        }),
        quest({
          id: 'task:AGT-002',
          title: 'Unclaimed ready quest',
          status: 'READY',
          hours: 1,
          description: 'Unclaimed ready quest',
          taskKind: 'delivery',
          campaignId: 'campaign:TRACE',
          intentId: 'intent:TRACE',
        }),
      ],
      campaigns: [campaign({ id: 'campaign:TRACE', title: 'Trace Campaign' })],
      intents: [intent({ id: 'intent:TRACE', title: 'Trace Intent' })],
      submissions: [
        submission({
          id: 'submission:AGT-001',
          questId: 'task:AGT-002',
          status: 'OPEN',
          submittedBy: 'agent.other',
          submittedAt: 100,
          tipPatchsetId: 'patchset:AGT-001',
        }),
      ],
      sortedTaskIds: ['task:AGT-001', 'task:AGT-002'],
      graphMeta: {
        maxTick: 42,
        myTick: 7,
        writerCount: 3,
        tipSha: 'abc1234',
      },
    });

    const readPort = makeOperationalReadPortDouble(snapshot, {
      noteNodes: [
        {
          id: 'note:handoff-1',
          props: {
            type: 'note',
            note_kind: 'handoff',
            title: 'Wrapped READY gating',
            authored_by: 'agent.hal',
            authored_at: 150,
          },
        },
      ],
      outgoing: {
        'note:handoff-1': [
          { nodeId: 'task:AGT-001', label: 'documents' },
          { nodeId: 'submission:AGT-001', label: 'documents' },
        ],
      },
    });

    const questEntities = [
      makeQuestEntity({
        id: 'task:AGT-001',
        title: 'Assigned ready quest',
        description: 'Assigned ready quest',
        assignedTo: 'agent.hal',
      }),
      makeQuestEntity({
        id: 'task:AGT-002',
        title: 'Unclaimed ready quest',
        description: 'Unclaimed ready quest',
      }),
    ];

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap(
        questEntities,
        {
          'task:AGT-001': [
            { type: 'authorized-by', to: 'intent:TRACE' },
            { type: 'belongs-to', to: 'campaign:TRACE' },
            { type: 'implements', to: 'req:AGT-001' },
          ],
          'task:AGT-002': [
            { type: 'authorized-by', to: 'intent:TRACE' },
            { type: 'belongs-to', to: 'campaign:TRACE' },
            { type: 'implements', to: 'req:AGT-002' },
          ],
          'req:AGT-001': [
            { type: 'has-criterion', to: 'criterion:AGT-001' },
          ],
          'req:AGT-002': [
            { type: 'has-criterion', to: 'criterion:AGT-002' },
          ],
        },
        {
          'req:AGT-001': [
            { type: 'decomposes-to', from: 'story:AGT-001' },
          ],
          'req:AGT-002': [
            { type: 'decomposes-to', from: 'story:AGT-002' },
          ],
        },
      ),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const briefing = await service.buildBriefing();

    expect(briefing.identity).toEqual({
      agentId: 'agent.hal',
      principalType: 'agent',
    });
    expect(briefing.assignments).toHaveLength(1);
    expect(briefing.assignments[0]?.quest.id).toBe('task:AGT-001');
    expect(briefing.assignments[0]?.nextAction?.kind).toBe('claim');
    expect(briefing.frontier).toHaveLength(1);
    expect(briefing.frontier[0]?.quest.id).toBe('task:AGT-002');
    expect(briefing.recommendationQueue).toEqual([]);
    expect(briefing.suggestionQueue).toEqual([]);
    expect(briefing.reviewQueue).toMatchObject([
      {
        submissionId: 'submission:AGT-001',
        questId: 'task:AGT-002',
        status: 'OPEN',
        nextStep: {
          kind: 'review',
          targetId: 'patchset:AGT-001',
          supportedByActionKernel: true,
        },
      },
    ]);
    expect(briefing.governanceQueue).toEqual([]);
    expect(briefing.recentHandoffs).toEqual([
      {
        noteId: 'note:handoff-1',
        title: 'Wrapped READY gating',
        authoredAt: 150,
        relatedIds: ['submission:AGT-001', 'task:AGT-001'],
      },
    ]);
    expect(briefing.graphMeta?.tipSha).toBe('abc1234');
    expect(briefing.diagnostics).toEqual([]);
    expect(briefing.alerts.map((alert) => alert.code)).toContain('review-queue');
  });

  it('ranks next candidates with current assignments ahead of general planning work', async () => {
    const snapshot = makeSnapshot({
      quests: [
        quest({
          id: 'task:AGT-READY',
          title: 'Assigned ready quest',
          status: 'READY',
          hours: 2,
          description: 'Assigned ready quest',
          taskKind: 'delivery',
          assignedTo: 'agent.hal',
          campaignId: 'campaign:TRACE',
          intentId: 'intent:TRACE',
        }),
        quest({
          id: 'task:AGT-PLAN',
          title: 'Readyable planned quest',
          status: 'PLANNED',
          hours: 3,
          description: 'Readyable planned quest',
          taskKind: 'delivery',
          campaignId: 'campaign:TRACE',
          intentId: 'intent:TRACE',
        }),
      ],
      campaigns: [campaign({ id: 'campaign:TRACE', title: 'Trace Campaign' })],
      intents: [intent({ id: 'intent:TRACE', title: 'Trace Intent' })],
      sortedTaskIds: ['task:AGT-READY', 'task:AGT-PLAN'],
    });

    const readPort = makeOperationalReadPortDouble(snapshot);

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap(
        [
          makeQuestEntity({
            id: 'task:AGT-READY',
            title: 'Assigned ready quest',
            description: 'Assigned ready quest',
            assignedTo: 'agent.hal',
          }),
          makeQuestEntity({
            id: 'task:AGT-PLAN',
            title: 'Readyable planned quest',
            status: 'PLANNED',
            hours: 3,
            description: 'Readyable planned quest',
          }),
        ],
        {
          'task:AGT-READY': [
            { type: 'authorized-by', to: 'intent:TRACE' },
            { type: 'belongs-to', to: 'campaign:TRACE' },
            { type: 'implements', to: 'req:AGT-READY' },
          ],
          'task:AGT-PLAN': [
            { type: 'authorized-by', to: 'intent:TRACE' },
            { type: 'belongs-to', to: 'campaign:TRACE' },
            { type: 'implements', to: 'req:AGT-PLAN' },
          ],
          'req:AGT-READY': [
            { type: 'has-criterion', to: 'criterion:AGT-READY' },
          ],
          'req:AGT-PLAN': [
            { type: 'has-criterion', to: 'criterion:AGT-PLAN' },
          ],
        },
        {
          'req:AGT-READY': [
            { type: 'decomposes-to', from: 'story:AGT-READY' },
          ],
          'req:AGT-PLAN': [
            { type: 'decomposes-to', from: 'story:AGT-PLAN' },
          ],
        },
      ),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const result = await service.next(5);

    expect(result.diagnostics).toEqual([]);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      kind: 'claim',
      targetId: 'task:AGT-READY',
      priority: 'P3',
      source: 'assignment',
    });
    expect(result.candidates[1]).toMatchObject({
      kind: 'ready',
      targetId: 'task:AGT-PLAN',
      priority: 'P3',
      source: 'planning',
    });
  });

  it('surfaces doctor prescriptions as recommendation work in briefing and next', async () => {
    const snapshot = makeSnapshot({
      quests: [
        quest({
          id: 'task:AGT-BLOCKED',
          title: 'Blocked quest',
          status: 'IN_PROGRESS',
          hours: 2,
          priority: 'P1',
          description: 'Quest is blocked by structural graph damage.',
          taskKind: 'delivery',
          assignedTo: 'agent.hal',
        }),
      ],
      sortedTaskIds: ['task:AGT-BLOCKED'],
    });

    const doctor = makeDoctor({
      status: 'error',
      blocking: true,
      healthy: false,
      summary: {
        issueCount: 1,
        blockingIssueCount: 1,
        errorCount: 1,
      },
      prescriptions: [{
        dedupeKey: 'structural-blocker:workflow-lineage:artifact:AGT-BLOCKED',
        groupingKey: 'structural-blocker:workflow-lineage',
        category: 'structural-blocker',
        summary: 'artifact:AGT-BLOCKED references a missing quest',
        suggestedAction: 'Repair workflow lineage before trying to settle the quest.',
        subjectId: 'artifact:AGT-BLOCKED',
        relatedIds: ['task:AGT-BLOCKED'],
        blockedTransitions: ['seal'],
        blockedTaskIds: ['task:AGT-BLOCKED'],
        basePriority: 'P0',
        effectivePriority: 'P0',
        materializable: true,
        sourceIssueCodes: ['orphan-scroll'],
      }],
    });

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([
        makeQuestEntity({
          id: 'task:AGT-BLOCKED',
          title: 'Blocked quest',
          status: 'IN_PROGRESS',
          priority: 'P1',
          description: 'Quest is blocked by structural graph damage.',
          assignedTo: 'agent.hal',
        }),
      ]),
      'agent.hal',
      makeOperationalReadPortDouble(snapshot).port,
      makeQuestReadPortDouble(),
      doctor,
    );

    const briefing = await service.buildBriefing();
    expect(briefing.recommendationQueue).toEqual([
      expect.objectContaining({
        id: 'structural-blocker:workflow-lineage:artifact:AGT-BLOCKED',
        category: 'structural-blocker',
        priority: 'P0',
        blockedTaskIds: ['task:AGT-BLOCKED'],
      }),
    ]);
    expect(briefing.alerts.map((alert) => alert.code)).toContain('graph-health-blockers');

    const next = await service.next(3);
    expect(next.candidates[0]).toMatchObject({
      kind: 'inspect',
      targetId: 'task:AGT-BLOCKED',
      source: 'doctor',
      priority: 'P1',
    });
  });

  it('includes review and merge candidates from active submission queues', async () => {
    const snapshot = makeSnapshot({
      quests: [
        quest({
          id: 'task:AGT-REVIEW',
          title: 'Quest awaiting review',
          status: 'IN_PROGRESS',
          hours: 2,
          description: 'Quest awaiting review',
          taskKind: 'delivery',
          assignedTo: 'agent.other',
          campaignId: 'campaign:TRACE',
          intentId: 'intent:TRACE',
        }),
        quest({
          id: 'task:AGT-MERGE',
          title: 'Quest awaiting merge',
          status: 'IN_PROGRESS',
          hours: 1,
          description: 'Quest awaiting merge',
          taskKind: 'delivery',
          assignedTo: 'agent.hal',
          campaignId: 'campaign:TRACE',
          intentId: 'intent:TRACE',
        }),
      ],
      campaigns: [campaign({ id: 'campaign:TRACE', title: 'Trace Campaign' })],
      intents: [intent({ id: 'intent:TRACE', title: 'Trace Intent' })],
      submissions: [
        submission({
          id: 'submission:AGT-REVIEW',
          questId: 'task:AGT-REVIEW',
          status: 'OPEN',
          submittedBy: 'agent.other',
          submittedAt: 100,
          tipPatchsetId: 'patchset:AGT-REVIEW',
        }),
        submission({
          id: 'submission:AGT-MERGE',
          questId: 'task:AGT-MERGE',
          status: 'APPROVED',
          submittedBy: 'agent.hal',
          submittedAt: 200,
          tipPatchsetId: 'patchset:AGT-MERGE',
        }),
      ],
      reviews: [
        review({
          id: 'review:AGT-MERGE',
          patchsetId: 'patchset:AGT-MERGE',
          verdict: 'approve',
          reviewedBy: 'human.reviewer',
          reviewedAt: 250,
        }),
      ],
      sortedTaskIds: ['task:AGT-REVIEW', 'task:AGT-MERGE'],
    });

    const readPort = makeOperationalReadPortDouble(snapshot);

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([
        makeQuestEntity({
          id: 'task:AGT-REVIEW',
          title: 'Quest awaiting review',
          status: 'IN_PROGRESS',
          description: 'Quest awaiting review',
          assignedTo: 'agent.other',
        }),
        makeQuestEntity({
          id: 'task:AGT-MERGE',
          title: 'Quest awaiting merge',
          status: 'IN_PROGRESS',
          description: 'Quest awaiting merge',
          assignedTo: 'agent.hal',
        }),
      ]),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const result = await service.next(5);

    expect(result.diagnostics).toEqual([]);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      kind: 'merge',
      targetId: 'submission:AGT-MERGE',
      source: 'submission',
      priority: 'P3',
      allowed: false,
      validationCode: 'requires-additional-input',
      args: { intoRef: 'main' },
    });
    expect(result.candidates[1]).toMatchObject({
      kind: 'review',
      targetId: 'patchset:AGT-REVIEW',
      source: 'submission',
      priority: 'P3',
      allowed: false,
      validationCode: 'requires-additional-input',
    });
  });

  it('surfaces governance attention in briefing and next', async () => {
    const snapshot = makeSnapshot({
      governanceArtifacts: [
        {
          id: 'comparison-artifact:AGT-GOV',
          type: 'comparison-artifact',
          recordedAt: 300,
          recordedBy: 'agent.hal',
          targetId: 'task:AGT-GOV',
          governance: {
            kind: 'comparison-artifact',
            freshness: 'fresh',
            attestation: {
              total: 0,
              approvals: 0,
              rejections: 0,
              other: 0,
              state: 'unattested',
            },
            series: {
              supersededByIds: [],
              latestInSeries: true,
            },
            comparison: {
              targetId: 'task:AGT-GOV',
            },
            settlement: {
              proposalCount: 0,
              executedCount: 0,
            },
          },
        },
      ],
    });

    const readPort = makeOperationalReadPortDouble(snapshot);

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([]),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const briefing = await service.buildBriefing();
    expect(briefing.governanceQueue).toMatchObject([
      {
        artifactId: 'comparison-artifact:AGT-GOV',
        artifactKind: 'comparison-artifact',
        semantics: {
          attentionState: 'review',
          expectedActor: 'human',
        },
      },
    ]);
    expect(briefing.alerts.map((alert) => alert.code)).toContain('governance-queue');

    const next = await service.next(3);
    expect(next.candidates[0]).toMatchObject({
      kind: 'inspect',
      targetId: 'comparison-artifact:AGT-GOV',
      source: 'governance',
      questStatus: 'Compared',
    });
    expect(next.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'attest',
        targetId: 'comparison-artifact:AGT-GOV',
        source: 'governance',
        requiresHumanApproval: true,
        validationCode: 'human-only-action',
      }),
      expect.objectContaining({
        kind: 'collapse_preview',
        targetId: 'comparison-artifact:AGT-GOV',
        source: 'governance',
        requiresHumanApproval: true,
        validationCode: 'human-only-action',
      }),
    ]));
  });

  it('surfaces queued ask-ai jobs in briefing and next', async () => {
    const snapshot = makeSnapshot({
      aiSuggestions: [
        {
          id: 'suggestion:ASK-001',
          type: 'ai-suggestion',
          kind: 'ask-ai',
          title: 'Recommend whether Q2 should be promoted',
          summary: 'Inspect task:Q2 and emit a visible recommendation about backlog promotion.',
          status: 'queued',
          audience: 'agent',
          origin: 'request',
          suggestedBy: 'human.ada',
          suggestedAt: 300,
          targetId: 'task:Q2',
          requestedBy: 'human.ada',
          why: 'Planning needs a recommendation before the next triage pass.',
          evidence: undefined,
          nextAction: 'Publish one or more visible advisory suggestions in response.',
          relatedIds: ['campaign:TRACE'],
        },
      ],
    });

    const readPort = makeOperationalReadPortDouble(snapshot);

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([]),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const briefing = await service.buildBriefing();
    expect(briefing.suggestionQueue).toMatchObject([
      {
        suggestionId: 'suggestion:ASK-001',
        suggestionKind: 'ask-ai',
        requestedBy: 'human.ada',
        semantics: {
          kind: 'suggestion',
          shapingState: 'backlog-attention',
          attentionState: 'ready',
          expectedActor: 'agent',
          suggestionKind: 'ask-ai',
        },
      },
    ]);
    expect(briefing.alerts.map((alert) => alert.code)).toContain('suggestion-queue');

    const next = await service.next(3);
    expect(next.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'suggest',
        targetId: 'suggestion:ASK-001',
        source: 'suggestion',
        priority: 'P2',
      }),
      expect.objectContaining({
        kind: 'inspect',
        targetId: 'suggestion:ASK-001',
        source: 'suggestion',
      }),
    ]));
  });

  it('reuses one operational graph context for snapshot and case-queue reads', async () => {
    const snapshot = makeSnapshot();
    const fetchEntityDetail = vi.fn(async () => ({
      id: 'case:C1',
      type: 'case',
      props: {
        type: 'case',
        question: 'Should the traceability split become governed work?',
        status: 'open',
        impact: 'local',
        risk: 'reversible-low',
        authority: 'human-only',
      },
      outgoing: [
        { nodeId: 'task:TRACE', label: 'concerns' },
        { nodeId: 'suggestion:TRACE', label: 'opened-from' },
      ],
      incoming: [],
    }));
    const readPort = makeOperationalReadPortDouble(snapshot, {
      caseNodes: [{
        id: 'case:C1',
        props: { type: 'case', status: 'open' },
      }],
      fetchEntityDetail,
    });

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([]),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const briefing = await service.buildBriefing();

    expect(readPort.port.openOperationalSession).toHaveBeenCalledTimes(1);
    expect(fetchEntityDetail).toHaveBeenCalledWith('case:C1');
    expect(briefing.caseQueue).toEqual([
      expect.objectContaining({
        caseId: 'case:C1',
        question: 'Should the traceability split become governed work?',
      }),
    ]);
  });

  it('keeps an inspect fallback for cases that are ready for judgment', async () => {
    const snapshot = makeSnapshot();
    const fetchEntityDetail = vi.fn(async () => ({
      id: 'case:C2',
      type: 'case',
      props: {
        type: 'case',
        question: 'Should the collapse plan be approved?',
        status: 'ready-for-judgment',
        impact: 'policy',
        risk: 'reversible-low',
        authority: 'human-only',
      },
      outgoing: [
        { nodeId: 'comparison-artifact:C2', label: 'concerns' },
      ],
      incoming: [],
    }));
    const readPort = makeOperationalReadPortDouble(snapshot, {
      caseNodes: [{
        id: 'case:C2',
        props: { type: 'case', status: 'ready-for-judgment' },
      }],
      fetchEntityDetail,
    });

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([]),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const next = await service.next(3);

    expect(next.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'inspect',
        targetId: 'case:C2',
        source: 'case',
        questTitle: 'Should the collapse plan be approved?',
        questStatus: 'ready-for-judgment',
        priority: 'P1',
      }),
    ]));
  });

  it('routes linked shaping work through case attention instead of routine suggestion pickup', async () => {
    const snapshot = makeSnapshot({
      aiSuggestions: [
        {
          id: 'suggestion:ASK-LINKED',
          type: 'ai-suggestion',
          kind: 'ask-ai',
          title: 'Should TRACE-LINKED become governed work?',
          summary: 'Inspect task:TRACE-LINKED and decide whether it requires governed handling.',
          status: 'queued',
          audience: 'agent',
          origin: 'request',
          suggestedBy: 'human.ada',
          suggestedAt: 310,
          targetId: 'task:TRACE-LINKED',
          requestedBy: 'human.ada',
          relatedIds: ['task:TRACE-LINKED'],
        },
      ],
    });
    const fetchEntityDetail = vi.fn(async () => ({
      id: 'case:C-LINKED',
      type: 'case',
      props: {
        type: 'case',
        question: 'Should TRACE-LINKED become governed work?',
        status: 'open',
        impact: 'local',
        risk: 'reversible-low',
        authority: 'human-only',
      },
      outgoing: [
        { nodeId: 'task:TRACE-LINKED', label: 'concerns' },
        { nodeId: 'suggestion:ASK-LINKED', label: 'opened-from' },
      ],
      incoming: [],
    }));
    const readPort = makeOperationalReadPortDouble(snapshot, {
      caseNodes: [{
        id: 'case:C-LINKED',
        props: { type: 'case', status: 'open' },
      }],
      outgoing: {
        'case:C-LINKED': [
          { nodeId: 'task:TRACE-LINKED', label: 'concerns' },
          { nodeId: 'suggestion:ASK-LINKED', label: 'opened-from' },
        ],
      },
      fetchEntityDetail,
    });

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([]),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const briefing = await service.buildBriefing();
    expect(briefing.suggestionQueue).toEqual([]);
    expect(briefing.caseQueue).toMatchObject([
      {
        caseId: 'case:C-LINKED',
        openedFromIds: ['suggestion:ASK-LINKED'],
        semantics: {
          kind: 'case',
          shapingState: 'governed-case',
        },
      },
    ]);

    const next = await service.next(5);
    expect(next.candidates).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'suggest',
        targetId: 'suggestion:ASK-LINKED',
      }),
    ]));
    expect(next.candidates).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'brief',
        targetId: 'case:C-LINKED',
        source: 'case',
      }),
    ]));
  });

  it('omits CHANGES_REQUESTED submissions from the briefing review queue', async () => {
    const snapshot = makeSnapshot({
      quests: [
        quest({
          id: 'task:AGT-002',
          title: 'Quest awaiting revision',
          status: 'READY',
          hours: 1,
          description: 'Quest awaiting revision',
          taskKind: 'delivery',
          campaignId: 'campaign:TRACE',
          intentId: 'intent:TRACE',
        }),
      ],
      campaigns: [campaign({ id: 'campaign:TRACE', title: 'Trace Campaign' })],
      intents: [intent({ id: 'intent:TRACE', title: 'Trace Intent' })],
      submissions: [
        submission({
          id: 'submission:AGT-CHANGES',
          questId: 'task:AGT-002',
          status: 'CHANGES_REQUESTED',
          submittedBy: 'agent.other',
          submittedAt: 100,
          tipPatchsetId: 'patchset:AGT-CHANGES',
        }),
      ],
      reviews: [
        review({
          id: 'review:AGT-CHANGES',
          patchsetId: 'patchset:AGT-CHANGES',
          verdict: 'request-changes',
          reviewedBy: 'human.reviewer',
          reviewedAt: 120,
        }),
      ],
    });

    const readPort = makeOperationalReadPortDouble(snapshot);

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([
        makeQuestEntity({
          id: 'task:AGT-002',
          title: 'Quest awaiting revision',
          description: 'Quest awaiting revision',
        }),
      ]),
      'agent.hal',
      readPort.port,
      makeQuestReadPortDouble(),
      makeDoctor(),
    );

    const briefing = await service.buildBriefing();

    expect(briefing.reviewQueue).toEqual([]);
  });

  it('builds quest work semantics from the causal cone fetched via QuestReadPort', async () => {
    const snapshot = makeSnapshot({
      quests: [
        quest({
          id: 'task:AGT-CONE',
          title: 'Quest with causal cone',
          status: 'READY',
          hours: 2,
          description: 'Quest with causal cone',
          taskKind: 'delivery',
          assignedTo: 'agent.hal',
        }),
      ],
      sortedTaskIds: ['task:AGT-CONE'],
    });

    const questEntity = makeQuestEntity({
      id: 'task:AGT-CONE',
      title: 'Quest with causal cone',
      status: 'READY',
      hours: 2,
      description: 'Quest with causal cone',
      assignedTo: 'agent.hal',
    });

    const requirement = new Requirement({
      id: 'req:AGT-CONE',
      description: 'Causal cone requirement',
      kind: 'functional',
      priority: 'must',
    });

    const criterion = new Criterion({
      id: 'criterion:AGT-CONE',
      description: 'Causal cone criterion',
      verifiable: true,
    });

    const evidence = new Evidence({
      id: 'evidence:AGT-CONE',
      kind: 'test',
      result: 'pass',
      producedAt: 1000,
      producedBy: 'agent.hal',
    });

    const policy = new Policy({
      id: 'policy:AGT-CONE',
      coverageThreshold: 1.0,
    });

    const questReadPort = makeQuestReadPortDouble({
      'task:AGT-CONE': {
        quest: questEntity,
        requirements: [
          {
            requirement,
            criteria: [
              {
                criterion,
                evidence: [evidence],
              },
            ],
          },
        ],
        policies: [policy],
      },
    });

    const readPort = makeOperationalReadPortDouble(snapshot);

    const service = new AgentBriefingService(
      makeGraphWithHandoffs([]),
      makeRoadmap([questEntity]),
      'agent.hal',
      readPort.port,
      questReadPort,
      makeDoctor(),
    );

    const briefing = await service.buildBriefing();

    expect(questReadPort.getQuestCone).toHaveBeenCalledWith('task:AGT-CONE');
    expect(briefing.assignments).toHaveLength(1);
    expect(briefing.assignments[0]?.semantics.requirements).toEqual([
      expect.objectContaining({
        id: 'req:AGT-CONE',
        description: 'Causal cone requirement',
        kind: 'functional',
        priority: 'must',
        criterionCount: 1,
      }),
    ]);
    expect(briefing.assignments[0]?.semantics.acceptanceCriteria).toEqual([
      expect.objectContaining({
        id: 'criterion:AGT-CONE',
        description: 'Causal cone criterion',
      }),
    ]);
    expect(briefing.assignments[0]?.semantics.evidenceSummary).toEqual(
      expect.objectContaining({
        totalEvidence: 1,
        criterionCount: 1,
      }),
    );
  });

  it.each(['failure last', 'failure first', 'policy past the limit', 'complete'] as const)(
    'keeps assignment evidence consistent in briefing and next with the coverage profile (%s)',
    async (scenario) => {
      const agentId = 'agent.hal';
      const assigned = makeQuestEntity({ assignedTo: agentId });
      const requirement = new Requirement({
        id: 'req:orders', description: 'Export orders', kind: 'functional', priority: 'must',
      });
      const criterion = new Criterion({
        id: 'criterion:orders', description: 'Preserve order IDs', verifiable: true,
      });
      const passes = Array.from({ length: 97 }, (_, index) => new Evidence({
        id: `evidence:${index + 1}`, kind: 'test', result: 'pass', producedAt: index + 1, producedBy: agentId,
      }));
      const failure = new Evidence({
        id: 'evidence:98', kind: 'test', result: 'fail', producedAt: 98, producedBy: agentId,
      });
      const cone = (evidence: Evidence[]): QuestCone => ({
        quest: assigned, requirements: [{ requirement, criteria: [{ criterion, evidence }] }], policies: [],
      });
      const complete = scenario === 'complete';
      const visibleFailure = scenario === 'failure first';
      const policyId = scenario === 'policy past the limit' ? 'policy:orders' : null;
      const inventory = complete || policyId ? passes : [...passes, failure];
      const visible = visibleFailure ? [failure, ...passes.slice(0, -1)] : passes;
      const readIdentity = { accessorId: agentId, role: 'agent' } as const;
      const questReadPort: QuestReadPort = {
        async getQuestCone(id) {
          if (id !== assigned.id) return null;
          return { value: cone(visible), completeness: complete ? 'complete' : 'truncated', cursor: null, readIdentity };
        },
      };

      // An older snapshot can omit completion or disagree with the current cone.
      const node = quest(assigned);
      if (scenario !== 'failure last') {
        node.computedCompletion = new QuestCompletionEvaluator().evaluate(cone(complete ? [failure] : passes));
      }
      const serviceFor = (coverage?: QuestCoverageProfile) => new AgentBriefingService(
        makeGraphWithHandoffs([]), makeRoadmap([assigned]), agentId,
        makeOperationalReadPortDouble(makeSnapshot({ quests: [node] })).port,
        questReadPort, makeDoctor(), coverage,
      );

      // Pin the legacy omission bug on exactly the same input as the guarded read.
      if (scenario === 'failure last') {
        const legacy = await serviceFor().buildBriefing();
        expect(legacy.assignments[0]?.semantics).toMatchObject({
          acceptanceCriteria: [{ id: criterion.id, state: 'unknown' }],
          evidenceSummary: { verdict: 'satisfied', criterionCount: 1, satisfiedCount: 0 },
        });
      }
      const service = serviceFor(questId => questId === assigned.id ? {
        questId, readIdentity, policy: { id: policyId, provenance: 'fixture:orders' },
        requirements: [{
          id: requirement.id,
          criteria: [{ id: criterion.id, evidenceIds: inventory.map(ev => ev.id) }],
        }],
      } : null);
      const briefing = async () => (await service.buildBriefing()).assignments
        .find(entry => entry.quest.id === assigned.id)?.semantics;
      const next = async () => (await service.next()).candidates
        .find(entry => entry.source === 'assignment' && entry.targetId === assigned.id)?.semantics;
      for (const view of visibleFailure ? [next, briefing] : [briefing, next]) {
        expect(await view(), view.name).toMatchObject({
          kind: 'quest',
          acceptanceCriteria: [{ id: criterion.id, state: complete ? 'satisfied' : 'unknown' }],
          evidenceSummary: {
            verdict: complete ? 'satisfied' : 'insufficient',
            totalEvidence: visible.length,
            criterionCount: 1,
            satisfiedCount: complete ? 1 : 0,
            coverage: {
              verdict: complete ? 'SATISFIED' : 'INSUFFICIENT_EVIDENCE',
              observedFailureIds: visibleFailure ? [failure.id] : [],
              gaps: complete ? [] : expect.arrayContaining([
                'truncated', policyId ? 'policy_gap' : 'inventory_mismatch',
              ]),
            },
          },
        });
      }
    },
  );
});
