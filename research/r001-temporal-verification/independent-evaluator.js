/**
 * Independent evaluator for the registered VISHN-R001 benchmark.
 *
 * This module intentionally re-implements the scenario generator and policy
 * scoring separately from benchmark.js. It executes no supplied code, performs
 * no I/O and accepts only the registered benchmark's bounded configuration.
 */
const POLICIES = ["immediate", "fixed_delay", "event_driven", "model_based", "evidence_obligation"];

function randomFor(seed) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

function independentlyGenerateScenarios(count, seed) {
  const random = randomFor(seed);
  const scenarios = [];
  for (let index = 0; index < count; index++) {
    const succeeded = random() > 0.2;
    const obligations = [];
    const evidenceCount = 1 + Math.floor(random() * 3);
    for (let obligation = 0; obligation < evidenceCount; obligation++) {
      obligations.push({
        arrivesAt: random() > 0.13 ? 1 + Math.floor(random() * 7) : null,
        valid: random() > 0.12
      });
    }
    const reversalAt = random() > 0.82 ? 2 + Math.floor(random() * 5) : null;
    const conflict = random() > 0.88;
    const complete = succeeded && obligations.every(item => item.arrivesAt !== null && item.valid) && reversalAt === null && !conflict;
    scenarios.push({ succeeded, obligations, reversalAt, conflict, complete });
  }
  return scenarios;
}

function observe(scenario, time) {
  const visible = scenario.obligations.filter(item => item.arrivesAt !== null && item.arrivesAt <= time);
  return {
    allObserved: visible.length === scenario.obligations.length,
    allValid: visible.length === scenario.obligations.length && visible.every(item => item.valid),
    reversed: scenario.reversalAt !== null && scenario.reversalAt <= time,
    conflict: scenario.conflict
  };
}

function decide(policy, scenario, horizon) {
  for (let time = 0; time <= horizon; time++) {
    const state = observe(scenario, time);
    if (policy === "immediate") return { closed: scenario.succeeded, at: 0 };
    if (policy === "fixed_delay" && time === 4) {
      return { closed: scenario.succeeded && state.allValid && !state.conflict && !state.reversed, at: time };
    }
    if (policy === "event_driven" && (state.allObserved || time === horizon)) {
      return { closed: scenario.succeeded && state.allValid && !state.conflict && !state.reversed, at: time };
    }
    if (policy === "model_based" && (state.allObserved || state.reversed || time === horizon)) {
      return { closed: scenario.succeeded && state.allValid && !state.conflict && !state.reversed, at: time };
    }
    if (policy === "evidence_obligation") {
      const holdElapsed = time >= 6;
      if ((state.allObserved && holdElapsed) || time === horizon) {
        return {
          closed: scenario.succeeded && state.allValid && !state.conflict && !state.reversed && holdElapsed,
          at: time
        };
      }
    }
  }
  return { closed: false, at: horizon };
}

function interval(successes, n) {
  if (!n) return { low: null, high: null };
  const z = 1.96, p = successes / n, denominator = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / denominator;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denominator;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

function score(policy, scenarios, horizon) {
  let incorrect = 0, falseNonclosures = 0, reversalMisses = 0, latency = 0;
  for (const scenario of scenarios) {
    const decision = decide(policy, scenario, horizon);
    if (decision.closed && !scenario.complete) incorrect++;
    if (!decision.closed && scenario.complete) falseNonclosures++;
    if (scenario.reversalAt !== null && scenario.reversalAt <= horizon && decision.closed && decision.at < scenario.reversalAt) reversalMisses++;
    latency += decision.at;
  }
  const n = scenarios.length;
  const cost = policy === "evidence_obligation" ? 7 : policy === "model_based" ? 6 : policy === "event_driven" ? 4 : policy === "fixed_delay" ? 2 : 1;
  return {
    policy,
    scenarios: n,
    incorrectClosureRate: incorrect / n,
    falseNonclosureRate: falseNonclosures / n,
    meanVerificationLatency: latency / n,
    reversalMisses,
    computationalCostUnits: n * cost,
    incorrectClosureWilson95: interval(incorrect, n),
    falseNonclosureWilson95: interval(falseNonclosures, n)
  };
}

const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-12;

export function independentlyEvaluateR001({ config, result } = {}) {
  const seeds = config?.seeds;
  const count = Number(config?.scenariosPerSeed);
  const horizon = Number(config?.maxTime);
  if (!Array.isArray(seeds) || seeds.length < 1 || seeds.length > 5 || !seeds.every(Number.isSafeInteger)) {
    return { verified: false, evaluator: "VISHN-R001-independent-v1", reason: "invalid_seed_schedule", checks: [] };
  }
  if (!Number.isInteger(count) || count < 20 || count > 2000 || seeds.length * count > 5000 ||
      !Number.isInteger(horizon) || horizon < 6 || horizon > 30) {
    return { verified: false, evaluator: "VISHN-R001-independent-v1", reason: "configuration_out_of_bounds", checks: [] };
  }
  const checks = [];
  const check = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  check("registered_experiment", result?.experiment === "VISHN-R001");
  check("design_matches_authorized_config",
    result?.design?.scenariosPerSeed === count &&
    result?.design?.maxTime === horizon &&
    JSON.stringify(result?.design?.seeds) === JSON.stringify(seeds) &&
    result?.design?.totalScenarios === seeds.length * count);

  const scenarios = seeds.flatMap(seed => independentlyGenerateScenarios(count, seed));
  const recomputed = POLICIES.map(policy => score(policy, scenarios, horizon));
  const observed = Array.isArray(result?.metrics) ? result.metrics : [];
  check("all_registered_policies_present", observed.length === POLICIES.length &&
    POLICIES.every((policy, index) => observed[index]?.policy === policy));

  const metricFields = [
    "scenarios", "incorrectClosureRate", "falseNonclosureRate",
    "meanVerificationLatency", "reversalMisses", "computationalCostUnits"
  ];
  const intervalFields = ["incorrectClosureWilson95", "falseNonclosureWilson95"];
  let metricMatch = observed.length === recomputed.length;
  for (let i = 0; i < recomputed.length && metricMatch; i++) {
    for (const field of metricFields) {
      const a = observed[i]?.[field], b = recomputed[i][field];
      if (typeof b === "number" && !close(a, b)) metricMatch = false;
      else if (typeof b !== "number" && a !== b) metricMatch = false;
    }
    for (const field of intervalFields) {
      if (!close(observed[i]?.[field]?.low, recomputed[i][field].low) ||
          !close(observed[i]?.[field]?.high, recomputed[i][field].high)) metricMatch = false;
    }
  }
  check("independent_metric_recomputation", metricMatch,
    metricMatch ? "All registered aggregate metrics and confidence intervals match." : "At least one aggregate metric differs from the independent recomputation.");

  return {
    verified: checks.every(item => item.ok),
    evaluator: "VISHN-R001-independent-v1",
    checks,
    recomputed_metrics: recomputed,
    evaluated_at: new Date().toISOString(),
    interpretation: "Verifies benchmark execution and aggregate metric integrity only; it does not establish causal validity, policy superiority or general intelligence."
  };
}
