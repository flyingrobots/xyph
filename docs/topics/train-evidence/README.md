# Train evidence · quest coverage

The quest reader counts the task, each requirement, criterion, execution and governing policy against a shared budget. A full page can be a complete answer, or it can end just before a deciding observation. The reader can return a null cursor in both cases.

## Opt-in comparison

For a fixed, authorized fixture use the same `QuestCoverageProfile` for the `coverage` option of `createObservedGraphProjectionFromGraph` and the optional seventh argument of `AgentBriefingService`. The callback supplies a reviewed inventory independent of the returned cone. Return null when it is unavailable. An explicit policy ID of null with provenance means a known absence of governance for that observation. An unknown policy cannot be represented as an approved absence.

```ts
const coverage: QuestCoverageProfile = id => id === 'task:exports' ? {
  questId: id,
  readIdentity: { accessorId: 'system', role: 'agent' },
  policy: { id: 'policy:strict', provenance: 'fixture:orders-v1' },
  requirements: [{
    id: 'req:exports',
    criteria: [{ id: 'criterion:exports', evidenceIds: ['evidence:run-0'] }],
  }],
} : null
```

The fixture host must bind the inventory to the same observer and immutable source cut. Identity and inventory matching cannot authenticate the producer, prove content immutability or authorize a policy. Do not construct the expected inventory by reflecting the same bounded read back at itself.

| Observation | Advisory result |
| --- | --- |
| Complete, expected paths and policy, no pending page | Evaluate the existing completion rule over the covered read. |
| Truncated, pending page, skipped inputs, missing timestamp, ambiguous governance or mismatched inventory | `INSUFFICIENT_EVIDENCE` with reasons and visible failure IDs for a matched observer. |
| Unavailable read, unknown scope or mismatched observer | Withhold the result and any failure IDs from the unbound read. |

Inspect `questDetail.coverage` or `semantics.evidenceSummary.coverage`. A partial read has no computed completion. The agent summary says `insufficient` and each visible criterion is `unknown`. Counts describe visible rows only. Any `legacyVerdict` is a diagnostic, including when it disagrees with the coverage guard. The guard preserves a reported failure without inferring a final failure.

## Rollout and recovery

Ordinary product callers omit the profile and retain their existing semantics. Removing the option rolls back the comparison. No CLI flag, storage migration, mutation or production authorization gate is introduced. For a gap, reacquire the missing inventory or make a complete observation at a named cut. A later read is a separate observation.

The [cycle](../../../design/cycles/0032-quest-read-coverage.md) and [case list](test-plan.md) cover the first read boundary. Candidate-specific reuse and train ejection analysis are separate work.
