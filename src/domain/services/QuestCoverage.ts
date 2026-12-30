import type { QuestCone, QuestConeRead } from '../../ports/QuestReadPort.js';
import type { ReadIdentity } from '../../ports/ReadTypes.js';
import type { ComputedCompletionSummary } from '../models/dashboard.js';
import { QuestCompletionEvaluator } from './QuestCompletionEvaluator.js';

/**
 * An independent inventory for a single authorized fixture cut. A null policy ID
 * means an explicitly ungoverned quest. Returning null for the scope means that
 * the producer cannot establish the inventory or policy at this cut.
 */
export interface QuestCoverageScope {
  readonly questId: string;
  readonly readIdentity: ReadIdentity;
  readonly policy: { readonly id: string | null; readonly provenance: string };
  readonly requirements: readonly {
    readonly id: string;
    readonly criteria: readonly {
      readonly id: string;
      readonly evidenceIds: readonly string[];
    }[];
  }[];
}

export type QuestCoverageProfile = (questId: string) => QuestCoverageScope | null;

type Gap = 'missing_read' | 'unknown_scope' | 'scope_mismatch' | 'truncated'
  | 'pending_page' | 'input_gap' | 'inventory_mismatch' | 'policy_gap';

interface CoverageObservation {
  readonly questId: string;
  readonly readIdentity: ReadIdentity | null;
  readonly completeness: 'complete' | 'truncated' | 'unavailable';
  readonly cursor: string | null;
  readonly policyProvenance: string | null;
  readonly observedFailureIds: readonly string[];
  readonly gaps: readonly Gap[];
  /** Compatibility diagnostic only. It never decides a partial read. */
  readonly legacyVerdict?: ComputedCompletionSummary['verdict'];
}

export type QuestCoverage = CoverageObservation & (
  | { readonly verdict: 'INSUFFICIENT_EVIDENCE'; readonly completion?: never }
  | { readonly verdict: ComputedCompletionSummary['verdict']; readonly completion: ComputedCompletionSummary }
);

// Match the complete path, so moving a witness between criteria cannot turn a
// partial read into a complete one. Reject duplicate IDs within each collection.
function matches<T extends { readonly id: string }, U extends { readonly id: string }>(
  expected: readonly T[], actual: readonly U[], check: (left: T, right: U) => boolean,
): boolean {
  if (expected.length !== actual.length) return false;
  const pending = new Map(actual.map(entry => [entry.id, entry]));
  if (pending.size !== actual.length) return false;
  return expected.every(item => {
    const found = pending.get(item.id);
    return found !== undefined && pending.delete(item.id) && check(item, found);
  });
}

function inventoryMatches(scope: QuestCoverageScope, cone: QuestCone): boolean {
  const seen = new Set<string>();
  return matches(scope.requirements, cone.requirements.map(entry => ({
    id: entry.requirement.id, criteria: entry.criteria,
  })), (req, actual) => matches(req.criteria, actual.criteria.map(entry => ({
    id: entry.criterion.id, evidence: entry.evidence,
  })), (criterion, observed) => {
    // The current evaluator indexes criteria by ID across all requirements.
    if (seen.has(criterion.id)) return false;
    seen.add(criterion.id);
    return matches(criterion.evidenceIds.map(id => ({ id })), observed.evidence, () => true);
  }));
}

export function projectQuestCoverage(
  questId: string, read: QuestConeRead | null, scope: QuestCoverageScope | null,
): QuestCoverage {
  const gaps: Gap[] = [];
  const withheld = {
    questId, readIdentity: null, completeness: 'unavailable', cursor: null,
    policyProvenance: null, observedFailureIds: [], verdict: 'INSUFFICIENT_EVIDENCE',
  } as const;
  if (!read) return { ...withheld, gaps: ['missing_read'] };
  if (!scope) return { ...withheld, gaps: ['unknown_scope'] };
  const { readIdentity, value, completeness, cursor } = read;
  if (questId !== scope.questId || questId !== value.quest.id ||
      readIdentity.accessorId !== scope.readIdentity.accessorId ||
      readIdentity.role !== scope.readIdentity.role) {
    return { ...withheld, gaps: ['scope_mismatch'] };
  }

  if (completeness !== 'complete') gaps.push('truncated');
  if (cursor !== null) gaps.push('pending_page');
  if (read.incompleteInputs) gaps.push('input_gap');
  if (!inventoryMatches(scope, value)) gaps.push('inventory_mismatch');
  const policyProvenance = scope.policy?.provenance?.trim() || null;
  const policyMatches = scope.policy?.id === null
    ? value.policies.length === 0
    : value.policies.length === 1 && value.policies[0]?.id === scope.policy?.id;
  if (!policyProvenance || !policyMatches) gaps.push('policy_gap');

  const observedFailureIds = value.requirements.flatMap(req => req.criteria.flatMap(
    entry => entry.evidence.filter(ev => ev.result === 'fail').map(ev => ev.id),
  )).sort();
  // A missing source timestamp can give the legacy path a host-clock fallback.
  // Suppress even that diagnostic when we cannot reproduce it from the source.
  const evaluator = new QuestCompletionEvaluator();
  const observation = {
    questId, readIdentity, completeness, cursor, policyProvenance,
    observedFailureIds, gaps,
  };
  if (gaps.length > 0) {
    return {
      ...observation,
      verdict: 'INSUFFICIENT_EVIDENCE',
      ...(read.incompleteInputs ? {} : { legacyVerdict: evaluator.evaluate(value).verdict }),
    };
  }
  const completion = evaluator.evaluate(value);
  return { ...observation, verdict: completion.verdict, completion, legacyVerdict: completion.verdict };
}
