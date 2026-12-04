import { advertorialEvaluationSlice } from "../../app/features/advertorial/advertorial-evaluation-slice";
import { bofAdEvaluationSlice } from "../../app/features/bof/bof-evaluation-slice";
import { creatorBriefEvaluationSlice } from "../../app/features/creator-brief/creator-brief-evaluation-slice";
import { tofAdEvaluationSlice } from "../../app/features/tof/tof-evaluation-slice";
import { evaluateDataset } from "../../app/lib/evaluations/evaluate-dataset";
import type { EvaluationDataset } from "../../app/lib/evaluations/evaluation.types";
import { syntheticEvaluationDataset } from "../../app/lib/evaluations/synthetic-dataset";

/**
 * The deterministic half of the Phase 3 evaluation gate: every project-owned
 * representative dataset — the novelty-foundation synthetic corpus and the
 * four deliverables' synthetic slices — evaluated twice through the shared
 * versioned evaluator, with the replay required to reproduce the first result
 * exactly. It needs no provider, credential, or private data. The
 * human-labeled held-out Beauty Co. corpus stays in its approved private boundary
 * and runs through the authorized held-out adapter; the production policy
 * numbers are selected from those results, not from this script.
 */
const DATASETS: readonly EvaluationDataset[] = [
  syntheticEvaluationDataset,
  advertorialEvaluationSlice,
  creatorBriefEvaluationSlice,
  tofAdEvaluationSlice,
  bofAdEvaluationSlice,
];

const reports = DATASETS.map((dataset) => {
  const first = evaluateDataset(dataset);
  const replay = evaluateDataset(dataset);
  if (JSON.stringify(first) !== JSON.stringify(replay)) {
    throw new Error(
      `${dataset.manifest.datasetId} evaluation replay was not reproducible.`,
    );
  }
  return {
    datasetId: first.manifest.datasetId,
    datasetVersion: first.manifest.datasetVersion,
    kind: first.manifest.kind,
    labelProvenance: first.manifest.labelProvenance,
    evaluatorVersion: first.evaluatorVersion,
    resultKey: first.resultKey,
    configuration: {
      generationPolicyId: first.configuration.generationPolicyId,
      policyVersion: first.configuration.policyVersion,
      promptVersionId: first.configuration.promptVersionId,
      judgePromptVersionId: first.configuration.judgePromptVersionId,
    },
    metrics: first.metrics,
  };
});

process.stdout.write(`${JSON.stringify({ reports }, null, 2)}\n`);
