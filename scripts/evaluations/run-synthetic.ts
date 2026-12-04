import { evaluateDataset } from "../../app/lib/evaluations/evaluate-dataset";
import { syntheticEvaluationDataset } from "../../app/lib/evaluations/synthetic-dataset";

const first = evaluateDataset(syntheticEvaluationDataset);
const replay = evaluateDataset(syntheticEvaluationDataset);
if (JSON.stringify(first) !== JSON.stringify(replay)) {
  throw new Error("Synthetic evaluation replay was not reproducible.");
}

process.stdout.write(
  `${JSON.stringify(
    {
      resultKey: first.resultKey,
      metrics: first.metrics,
    },
    null,
    2,
  )}\n`,
);
