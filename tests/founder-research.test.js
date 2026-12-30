import test from "node:test";
import assert from "node:assert/strict";
import { GenesisWorkspace, GenesisMemoryBackend } from "../engine/genesis-workspace.js";
import { MemoryResearchJobBackend, PersistentResearchScheduler } from "../engine/research-scheduler.js";
import { createFounderResearchJob, ensureGenesisRecordsForJob, parseFounderResearchCommand, R001_EXPERIMENT_ID } from "../engine/founder-research.js";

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
