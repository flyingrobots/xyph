# Quest coverage test plan

The case IDs below are local to the coverage comparison. Each oracle is checked against a pinned inventory or an independently supplied complete input.

| Case ID | Requirement ID | Oracle | Evidence type | Status | Evidence anchor |
| --- | --- | --- | --- | --- | --- |
| CASE_QC_01 | X18 · #89 | A complete 97-pass control satisfies. Exactly one of 98 positions hides the failure from the legacy evaluator. | vitest-unit | implemented | [WarpQuestReadCoverage](../../../test/unit/WarpQuestReadCoverage.test.ts) · loses the newer failure only in the last of all 98 traversal positions |
| CASE_QC_02 | X18 · #89 | Identical partial envelopes have opposite full judgments in both directions. | vitest-unit | implemented | [WarpQuestReadCoverage](../../../test/unit/WarpQuestReadCoverage.test.ts) · returns identical truncated envelopes for opposite full verdicts in either direction |
| CASE_QC_03 | X19 · #94 | Both partial orders are insufficient. Only one reveals the failure. A bare cone cannot be passed. | vitest-unit | implemented | [QuestCoverage](../../../test/unit/QuestCoverage.test.ts) · requires a bounded envelope, including for complete observations |
| CASE_QC_04 | X19 · #94 | A governance read crossing the limit withholds completion even though the detail includes the policy. | vitest-integration | implemented | [CoveredQuestDetail](../../../test/integration/CoveredQuestDetail.test.ts) · withholds completion when 97 passing observations crowd out the governing policy |
| CASE_QC_05 | X19 · #94 | A dangling source cannot count as evidence coverage. | vitest-integration | implemented | [CoveredQuestDetail](../../../test/integration/CoveredQuestDetail.test.ts) · withholds completion when the reader skips a linked evidence node below the cap |
| CASE_QC_06 | X19 · #94 | An absent production time cannot order evidence. | vitest-integration | implemented | [CoveredQuestDetail](../../../test/integration/CoveredQuestDetail.test.ts) · does not let a missing source timestamp acquire ordering authority |
| CASE_QC_07 | X21 · #95 | Briefing and next retain incomplete posture despite omitted or stale completion. A complete passing read overrides a stale failure. | vitest-unit | implemented | [AgentBriefingService](../../../test/unit/AgentBriefingService.test.ts) · keeps assignment evidence consistent in briefing and next with the coverage profile (%s) |

Run the focused suite from the repository root.

```sh
npm run test:local -- test/unit/WarpQuestReadCoverage.test.ts test/unit/QuestCoverage.test.ts test/integration/CoveredQuestDetail.test.ts test/unit/AgentBriefingService.test.ts
```
