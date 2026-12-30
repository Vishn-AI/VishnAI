import { randomUUID } from "node:crypto";

export const R001_EXPERIMENT_ID = "VISHN-R001";
export const R001_QUESTION = "Under incomplete evidence, does the evidence-obligation policy reduce incorrect outcome closures relative to registered baselines without unacceptable false nonclosure or verification-latency costs?";
export const R001_SCOPE = "Bounded execution smoke pilot: one fixed seed, five synthetic scenarios, eight time units. This validates the execution and evaluation pathway, not statistical significance. No production data, external side effects, arbitrary code execution or claims about general intelligence.";

const validSeeds = value => Array.isArray(value) && value.length >= 1 && value.length <= 5 &&
  value.every(seed => Number.isSafeInteger(seed) && seed >= 0);

export function parseFounderResearchCommand(message) {
  if (typeof message !== "string") return { kind: "none" };
  const value = message.trim();
  const match = value.match(/^(?:research|run)\s+r001\b(?:\s*[:—-]\s*(.*))?$/i);
  if (match) return { kind: "r001", note: (match[1] || "").trim().slice(0, 1200) };
  if (/^(?:research|run)\s*[:—-]/i.test(value)) {
    return { kind: "unsupported", message: "The only remotely executable experiment currently registered is VISHN-R001. No arbitrary research code or unregistered experiment will be run." };
  }
  return { kind: "none" };
}

export function createFounderResearchJob({
  research,
  scheduler,
  founderNote = "",
  seeds = [11],
  scenariosPerSeed = 5,
  maxTime = 8,
  ids = {},
  followupOf = null
} = {}) {
  if (!research || !scheduler) throw new Error("Persistent Genesis research workspace and scheduler are required.");
  if (!validSeeds(seeds)) throw new Error("The registered R001 experiment accepts one to five non-negative integer seeds.");
  if (!Number.isInteger(scenariosPerSeed) || scenariosPerSeed < 5 || scenariosPerSeed > 1000 ||
      seeds.length * scenariosPerSeed > 5000) throw new Error("R001 scenario budget exceeds its registered limits.");
  if (!Number.isInteger(maxTime) || maxTime < 6 || maxTime > 30) throw new Error("R001 maxTime must be between 6 and 30.");
  const note = String(founderNote || "").trim().slice(0, 1200);
  const objectiveId = ids.objective_id || "obj_" + randomUUID();
  const hypothesisId = ids.hypothesis_id || "hyp_" + randomUUID();
  const experimentId = ids.experiment_id || "exp_" + randomUUID();
  if (research.state.objectives[objectiveId] || research.state.hypotheses[hypothesisId] || research.state.experiments[experimentId]) {
    throw new Error("Research objective identifiers already exist.");
  }
  const config = {
    seeds: [...seeds],
    scenariosPerSeed,
    maxTime,
    experiment_id: R001_EXPERIMENT_ID,
    genesis: { objective_id: objectiveId, hypothesis_id: hypothesisId, experiment_id: experimentId },
    followup_of: followupOf
  };
  const scope = R001_SCOPE + (note ? " Founder context: " + note : "");
  const job = scheduler.create({
    question: R001_QUESTION,
    scope,
    config,
    budget_runs: 1
  });
  try {
    const objective = research.createObjective({
      id: objectiveId,
      title: "VISHN-R001 — Temporal outcome verification",
      question: R001_QUESTION,
      scope,
      success_criteria: [
        "Execute only the registered deterministic benchmark under the approved seed and scenario budget.",
        "Preserve the complete benchmark output, configuration, evaluator checks and content hashes.",
        "An independently implemented evaluator must reproduce every registered metric.",
        "Do not claim policy superiority or general intelligence from this synthetic benchmark."
      ]
    });
    const hypothesis = research.registerHypothesis({
      id: hypothesisId,
      objective_id: objectiveId,
      statement: "The evidence-obligation policy reduces incorrect closures under incomplete evidence while keeping false nonclosure and latency within the registered trade-off.",
      null_hypothesis: "The evidence-obligation policy does not improve the registered trade-off over the fixed-delay and event-driven baselines.",
      falsifier: "Independent evaluation finds no reduction in incorrect closure, or finds unacceptable false nonclosure or latency costs.",
      metric: "incorrectClosureRate, falseNonclosureRate, meanVerificationLatency, reversalMisses, computationalCostUnits",
      rationale: "Pre-registered synthetic benchmark hypothesis. It is a testable proposition, not an established result."
    });
    const experiment = research.registerExperiment({
      id: experimentId,
      hypothesis_id: hypothesisId,
      protocol: JSON.stringify({
        experiment_id: R001_EXPERIMENT_ID,
        config: { seeds, scenariosPerSeed, maxTime },
        evaluator: "VISHN-R001-independent-v1",
        execution: "registered pure-function runner; no filesystem, network, arbitrary code or external side effects"
      }),
      baseline: "Immediate, fixed-delay, event-driven and deterministic model-based policies.",
      metrics: ["incorrectClosureRate", "falseNonclosureRate", "meanVerificationLatency", "reversalMisses", "computationalCostUnits"],
      seed_schedule: seeds,
      implementation_ref: "research/r001-temporal-verification/benchmark.js"
    });
    return { job, objective, hypothesis, experiment };
  } catch (error) {
    try { scheduler.cancel(job.id); } catch {}
    throw error;
  }
}

/**
 * Repair partial Genesis registration after a Worker interruption.
 * The scheduler job is the durable intent record; this reconstructs only its
 * fixed registered R001 objective/hypothesis/protocol, never inferred results.
 */
export function ensureGenesisRecordsForJob({ research, job } = {}) {
  const refs = job?.config?.genesis;
  if (!research || !refs?.objective_id || !refs?.hypothesis_id || !refs?.experiment_id) return { repaired: false, reason: "missing_genesis_references" };
  if (!research.state.objectives[refs.objective_id]) {
    research.createObjective({
      id: refs.objective_id,
      title: "VISHN-R001 — Temporal outcome verification",
      question: R001_QUESTION,
      scope: String(job.scope || R001_SCOPE),
      success_criteria: [
        "Execute only the registered deterministic benchmark under the approved seed and scenario budget.",
        "Preserve the complete benchmark output, configuration, evaluator checks and content hashes.",
        "An independently implemented evaluator must reproduce every registered metric.",
        "Do not claim policy superiority or general intelligence from this synthetic benchmark."
      ]
    });
  }
  if (!research.state.hypotheses[refs.hypothesis_id]) {
    research.registerHypothesis({
      id: refs.hypothesis_id,
      objective_id: refs.objective_id,
      statement: "The evidence-obligation policy reduces incorrect closures under incomplete evidence while keeping false nonclosure and latency within the registered trade-off.",
      null_hypothesis: "The evidence-obligation policy does not improve the registered trade-off over the fixed-delay and event-driven baselines.",
      falsifier: "Independent evaluation finds no reduction in incorrect closure, or finds unacceptable false nonclosure or latency costs.",
      metric: "incorrectClosureRate, falseNonclosureRate, meanVerificationLatency, reversalMisses, computationalCostUnits",
      rationale: "Pre-registered synthetic benchmark hypothesis. It is a testable proposition, not an established result."
    });
  }
  if (!research.state.experiments[refs.experiment_id]) {
    research.registerExperiment({
      id: refs.experiment_id,
      hypothesis_id: refs.hypothesis_id,
      protocol: JSON.stringify({
        experiment_id: R001_EXPERIMENT_ID,
        config: { seeds: job.config.seeds, scenariosPerSeed: job.config.scenariosPerSeed, maxTime: job.config.maxTime },
        evaluator: "VISHN-R001-independent-v1",
        execution: "registered pure-function runner; no filesystem, network, arbitrary code or external side effects"
      }),
      baseline: "Immediate, fixed-delay, event-driven and deterministic model-based policies.",
      metrics: ["incorrectClosureRate", "falseNonclosureRate", "meanVerificationLatency", "reversalMisses", "computationalCostUnits"],
      seed_schedule: job.config.seeds,
      implementation_ref: "research/r001-temporal-verification/benchmark.js"
    });
  }
  return { repaired: true, objective_id: refs.objective_id, hypothesis_id: refs.hypothesis_id, experiment_id: refs.experiment_id };
}

/**
 * Downshift the one-time bootstrap job only after its durable lease is stale.
 * The original full-size protocol is preserved; a new pilot experiment is
 * registered so the smaller run cannot masquerade as the original design.
 */
export function downshiftStaleFounderR001ToPilot({ research, scheduler, now = new Date().toISOString(), leaseTimeoutMs = 120000 } = {}) {
  if (!research || !scheduler) return { status: "blocked", reason: "missing_persistent_dependencies" };
  const job = scheduler.list().find(item => item.config?.genesis?.objective_id === "obj_vishn_foundation_r001");
  if (!job) return { status: "not_found" };
  if (job.runs_used > 0 || scheduler.runs(job.id).length > 0) return { status: "already_executed" };
  if (job.config?.genesis?.experiment_id === "exp_vishn_foundation_r001_smoke5") return { status: "already_pilot" };
  const staleBefore = new Date(Date.parse(now) - leaseTimeoutMs).toISOString();
  if (job.status === "running") {
    if (job.started_at && job.started_at > staleBefore) return { status: "active_lease" };
    scheduler.backend.recoverInterrupted?.(now, staleBefore);
  }
  const current = scheduler.backend.get(job.id);
  if (!current || !["approved", "awaiting_approval", "paused"].includes(current.status)) {
    return { status: "not_eligible", job_status: current?.status || "missing" };
  }
  const refs = current.config.genesis;
  const pilotExperimentId = "exp_vishn_foundation_r001_smoke5";
  const pilotConfig = { seeds: [11], scenariosPerSeed: 5, maxTime: 8 };
  if (!research.state.experiments[pilotExperimentId]) {
    research.registerExperiment({
      id: pilotExperimentId,
      hypothesis_id: refs.hypothesis_id,
      protocol: JSON.stringify({
        experiment_id: R001_EXPERIMENT_ID,
        mode: "execution-smoke-pilot",
        config: pilotConfig,
        evaluator: "VISHN-R001-independent-v1",
        purpose: "Verify remote execution, persistence, independent metric recomputation and restart recovery. Not powered for a scientific superiority claim."
      }),
      baseline: "Immediate, fixed-delay, event-driven and deterministic model-based verification.",
      metrics: ["incorrectClosureRate", "falseNonclosureRate", "meanVerificationLatency", "reversalMisses", "computationalCostUnits"],
      seed_schedule: pilotConfig.seeds,
      implementation_ref: "research/r001-temporal-verification/benchmark.js"
    });
  }
  const config = {
    ...current.config,
    ...pilotConfig,
    experiment_id: R001_EXPERIMENT_ID,
    genesis: { ...refs, experiment_id: pilotExperimentId }
  };
  const updated = scheduler.backend.update(current.id, {
    config,
    status: "approved",
    started_at: null,
    updated_at: now,
    last_error: null,
    next_action: "Rescaled to the separately registered five-scenario execution smoke pilot after repeated runtime interruptions. The original full-size protocol remains preserved and unclaimed."
  });
  return { status: "pilot_queued", job_id: updated.id, experiment_id: pilotExperimentId, config: pilotConfig };
}
