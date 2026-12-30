import test from "node:test";
import assert from "node:assert/strict";
import { runVishnR001 } from "../research/r001-temporal-verification/benchmark.js";
import { independentlyEvaluateR001 } from "../research/r001-temporal-verification/independent-evaluator.js";

test("independent evaluator reproduces every registered R001 metric", () => {
  const config = { seeds: [11, 29], scenariosPerSeed: 40, maxTime: 8 };
  const result = runVishnR001(config);
  const evaluation = independentlyEvaluateR001({ config, result });
  assert.equal(evaluation.verified, true);
  assert.ok(evaluation.checks.every(item => item.ok));
});

test("independent evaluator rejects altered metrics", () => {
  const config = { seeds: [11], scenariosPerSeed: 40, maxTime: 8 };
  const result = runVishnR001(config);
  result.metrics[0].incorrectClosureRate = 0.987;
  const evaluation = independentlyEvaluateR001({ config, result });
  assert.equal(evaluation.verified, false);
  assert.ok(evaluation.checks.some(item => item.name === "independent_metric_recomputation" && !item.ok));
});

test("independent evaluator rejects out-of-budget configurations", () => {
  const result = runVishnR001({ seeds: [11], scenariosPerSeed: 20, maxTime: 8 });
  const evaluation = independentlyEvaluateR001({ config: { seeds: [11, 12, 13, 14, 15, 16], scenariosPerSeed: 2000, maxTime: 8 }, result });
  assert.equal(evaluation.verified, false);
  assert.equal(evaluation.reason, "invalid_seed_schedule");
});
