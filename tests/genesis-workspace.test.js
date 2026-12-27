import test from "node:test";
import assert from "node:assert/strict";
import { GenesisWorkspace, GenesisMemoryBackend } from "../engine/genesis-workspace.js";

function fixture() {
  const backend = new GenesisMemoryBackend();
  const workspace = new GenesisWorkspace(backend, { clock: () => new Date("2026-12-27T05:00:00.000Z") });
  return { backend, workspace };
}

test("Genesis records a preregistered research chain and verifies its hash-linked journal", () => {
  const { backend, workspace } = fixture();
  workspace.createObjective({
    id: "obj-001", title: "Test compositional transfer",
    question: "Does a learned composition transfer to unseen primitive combinations?",
    scope: "Finite symbolic transformations in the registered DSL.",
    success_criteria: ["Candidate exceeds baseline on a disjoint held-out set."]
  });
  workspace.registerHypothesis({
    id: "hyp-001", objective_id: "obj-001",
    statement: "A composition-aware learner improves exact accuracy on held-out compositions.",
    null_hypothesis: "Candidate accuracy is no better than the direct-search baseline.",
    falsifier: "The paired held-out score difference is zero or negative.",
    metric: "paired_exact_accuracy_delta", rationale: "Composition may support transfer beyond memorised examples."
  });
  workspace.registerExperiment({
    id: "exp-001", hypothesis_id: "hyp-001", protocol: "Use fixed seeds and disjoint train, validation and test generators.",
    baseline: "Uniform-prior beam search", metrics: ["exact_accuracy", "expansions", "latency_ms"],
    seed_schedule: [11, 17, 23], implementation_ref: "commit:abc123"
  });
  workspace.recordResult({
    id: "res-001", experiment_id: "exp-001", run_id: "run-001", status: "completed",
    metrics: { candidate_accuracy: 0.72, baseline_accuracy: 0.61 }, evidence_refs: ["artifact:run-001.json"],
    evaluator: "exact-match-v1", limitations: ["Synthetic DSL only."], verified: true
  });
  workspace.recordFinding({
    id: "find-001", hypothesis_id: "hyp-001", status: "supported",
    statement: "The candidate improved exact accuracy in this registered synthetic evaluation.",
    evidence_refs: ["res-001"], limitations: ["One task family; independent replication pending."]
  });
  assert.equal(workspace.verifyChain().ok, true);
  assert.equal(workspace.snapshot().event_count, 5);
  const recovered = new GenesisWorkspace(backend);
  assert.equal(recovered.snapshot().findings["find-001"].status, "supported");
});

test("Genesis refuses unsupported findings and unknown experiment links", () => {
  const { workspace } = fixture();
  workspace.createObjective({ id: "obj-001", title: "A test", question: "A falsifiable question?", scope: "Bounded", success_criteria: ["A result"] });
  workspace.registerHypothesis({ id: "hyp-001", objective_id: "obj-001", statement: "A candidate improves.", null_hypothesis: "No improvement.", falsifier: "No gain.", metric: "gain", rationale: "Test." });
  workspace.registerExperiment({ id: "exp-001", hypothesis_id: "hyp-001", protocol: "Protocol.", baseline: "Baseline.", metrics: ["score"] });
  workspace.recordResult({ id: "res-001", experiment_id: "exp-001", run_id: "run-001", status: "completed", metrics: { score: 1 }, evidence_refs: ["artifact:1"], evaluator: "test", verified: false });
  assert.throws(() => workspace.recordFinding({ id: "find-001", hypothesis_id: "hyp-001", status: "supported", statement: "Unsupported.", evidence_refs: ["res-001"] }), /verified completed result/);
  assert.throws(() => workspace.recordResult({ id: "res-002", experiment_id: "missing", run_id: "run-002", status: "completed", metrics: {}, evidence_refs: ["x"], evaluator: "test" }), /Unknown experiment/);
});

test("Genesis rejects tampering after recovery", () => {
  const { backend, workspace } = fixture();
  workspace.createObjective({ id: "obj-001", title: "A test", question: "A falsifiable question?", scope: "Bounded", success_criteria: ["A result"] });
  backend.events[0].data.title = "tampered";
  assert.throws(() => new GenesisWorkspace(backend), /integrity failure/);
});
