import test from "node:test";
import assert from "node:assert/strict";
import { runVishnR001 } from "../research/r001-temporal-verification/benchmark.js";

test("VISHN-R001 runs all declared baselines and candidate", () => {
  const result = runVishnR001({ seeds: [11, 29], scenariosPerSeed: 40 });
  assert.equal(result.experiment, "VISHN-R001");
  assert.equal(result.design.totalScenarios, 80);
  assert.deepEqual(result.metrics.map(row => row.policy), [
    "immediate", "fixed_delay", "event_driven", "model_based", "evidence_obligation"
  ]);
  for (const metric of result.metrics) {
    assert.equal(metric.scenarios, 80);
    assert.ok(metric.incorrectClosureRate >= 0 && metric.incorrectClosureRate <= 1);
    assert.ok(metric.falseNonclosureRate >= 0 && metric.falseNonclosureRate <= 1);
    assert.ok(metric.computationalCostUnits > 0);
  }
});

test("VISHN-R001 is reproducible for fixed seeds and configuration", () => {
  const config = { seeds: [101, 202], scenariosPerSeed: 50 };
  const first = runVishnR001(config);
  const second = runVishnR001(config);
  assert.deepEqual(first.metrics, second.metrics);
});

test("VISHN-R001 rejects invalid experimental configurations", () => {
  assert.throws(() => runVishnR001({ seeds: [] }), /seed/);
  assert.throws(() => runVishnR001({ scenariosPerSeed: 1 }), /scenariosPerSeed/);
});
