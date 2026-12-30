import test from "node:test";
import assert from "node:assert/strict";
import { GenesisWorkspace, GenesisMemoryBackend } from "../engine/genesis-workspace.js";
import { MemoryResearchJobBackend, PersistentResearchScheduler } from "../engine/research-scheduler.js";
import { createFounderResearchJob, downshiftStaleFounderR001ToPilot, ensureGenesisRecordsForJob, parseFounderResearchCommand, R001_EXPERIMENT_ID } from "../engine/founder-research.js";

function setup() {
  const research = new GenesisWorkspace(new GenesisMemoryBackend());
  const backend = new MemoryResearchJobBackend();
  const scheduler = new PersistentResearchScheduler({
    backend,
    runner: async config => ({ experiment: R001_EXPERIMENT_ID, design: { seeds: config.seeds, scenariosPerSeed: config.scenariosPerSeed, maxTime: config.maxTime, totalScenarios: config.seeds.length * config.scenariosPerSeed }, metrics: [] }),
    evaluator: async () => ({ verified: true, evaluator: "test-independent" })
  });
  return { research, scheduler };
}

test("founder command accepts only the registered R001 execution path", () => {
  assert.deepEqual(parseFounderResearchCommand("research R001: replicate the initial result"), { kind: "r001", note: "replicate the initial result" });
  assert.equal(parseFounderResearchCommand("research: arbitrary code").kind, "unsupported");
  assert.equal(parseFounderResearchCommand("hello Vishn").kind, "none");
});

test("founder research registration creates a persistent objective, hypothesis, experiment and approval-gated job", () => {
  const { research, scheduler } = setup();
  const created = createFounderResearchJob({ research, scheduler, founderNote: "Test the first end-to-end pathway." });
  assert.equal(created.job.status, "awaiting_approval");
  assert.equal(created.job.config.experiment_id, R001_EXPERIMENT_ID);
  assert.equal(research.state.objectives[created.objective.id].status, "open");
  assert.equal(research.state.hypotheses[created.hypothesis.id].objective_id, created.objective.id);
  assert.equal(research.state.experiments[created.experiment.id].hypothesis_id, created.hypothesis.id);
  assert.equal(created.job.config.genesis.objective_id, created.objective.id);
  assert.equal(research.verifyChain().ok, true);
});

test("founder research registration rejects unsupported experiment identifiers", () => {
  const { research, scheduler } = setup();
  assert.throws(() => scheduler.create({ question: "unregistered", scope: "unsupported", config: { experiment_id: "ARBITRARY-CODE" }, budget_runs: 1 }), /Only the registered VISHN-R001/);
});

test("partial Genesis registration is repaired from the persistent authorised job", () => {
  const { research, scheduler } = setup();
  const created = createFounderResearchJob({ research, scheduler });
  const refs = created.job.config.genesis;
  delete research.state.experiments[refs.experiment_id];
  const repaired = ensureGenesisRecordsForJob({ research, job: created.job });
  assert.equal(repaired.repaired, true);
  assert.ok(research.state.experiments[refs.experiment_id]);
  assert.equal(research.verifyChain().ok, true);
});

test("stale bootstrap is re-registered as a bounded pilot without overwriting the original protocol", () => {
  const { research, scheduler } = setup();
  const created = createFounderResearchJob({ research, scheduler, ids: {
    objective_id: "obj_vishn_foundation_r001",
    hypothesis_id: "hyp_vishn_foundation_r001",
    experiment_id: "exp_vishn_foundation_r001"
  }, seeds: [11,29,47,83,101], scenariosPerSeed: 500 });
  scheduler.approve(created.job.id, "founder_explicit_request", "bounded_r001_replication_chain");
  const started = new Date(1700000000000).toISOString();
  scheduler.backend.update(created.job.id, { status: "running", started_at: started, attempts: 1 });
  const now = new Date(1700000000000 + 5 * 60 * 1000).toISOString();
  const result = downshiftStaleFounderR001ToPilot({ research, scheduler, now, leaseTimeoutMs: 120000 });
  assert.equal(result.status, "pilot_queued");
  const job = scheduler.backend.get(created.job.id);
  assert.equal(job.status, "approved");
  assert.deepEqual(job.config.seeds, [11]);
  assert.equal(job.config.scenariosPerSeed, 5);
  assert.equal(job.config.genesis.experiment_id, "exp_vishn_foundation_r001_smoke5");
  assert.ok(research.state.experiments["exp_vishn_foundation_r001"]);
  assert.ok(research.state.experiments["exp_vishn_foundation_r001_smoke5"]);
});

test("bootstrap pilot migration does not interrupt a live execution lease", () => {
  const { research, scheduler } = setup();
  const created = createFounderResearchJob({ research, scheduler, ids: {
    objective_id: "obj_vishn_foundation_r001",
    hypothesis_id: "hyp_vishn_foundation_r001",
    experiment_id: "exp_vishn_foundation_r001"
  }, seeds: [11,29,47,83,101], scenariosPerSeed: 500 });
  scheduler.approve(created.job.id);
  const now = new Date(1700000000000).toISOString();
  scheduler.backend.update(created.job.id, { status: "running", started_at: now, attempts: 1 });
  const result = downshiftStaleFounderR001ToPilot({ research, scheduler, now, leaseTimeoutMs: 120000 });
  assert.equal(result.status, "active_lease");
  assert.equal(scheduler.backend.get(created.job.id).status, "running");
  assert.equal(scheduler.backend.get(created.job.id).config.scenariosPerSeed, 500);
});
