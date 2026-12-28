import test from "node:test";
import assert from "node:assert/strict";
import { answerFounderMessage } from "../engine/founder-conversation.js";

test("founder conversation reports only recorded research objectives", () => {
  const result = answerFounderMessage("What are we researching?", {
    research: {
      objectives: { obj_a: { id: "obj_a", title: "Temporal verification", question: "Can evidence obligations reduce incorrect closures?", status: "open" } },
      hypotheses: {}, experiments: {}, results: {}, findings: {}
    },
    jobs: []
  });
  assert.match(result.answer, /Temporal verification/);
  assert.deepEqual(result.evidence.map(item => item.id), ["obj_a"]);
  assert.equal(result.mode, "evidence_grounded_native");
});

test("founder conversation does not invent completed work", () => {
  const result = answerFounderMessage("What did you accomplish?", {
    research: { objectives: {}, hypotheses: {}, experiments: {}, results: {}, findings: {} },
    jobs: []
  });
  assert.match(result.answer, /No completed research runs or findings are recorded/);
});

test("founder conversation explicitly bounds unsupported requests", () => {
  const result = answerFounderMessage("Derive a new theory of quantum gravity", {});
  assert.match(result.answer, /cannot yet reason reliably about that subject/);
  assert.equal(result.evidence.length, 0);
});

test("founder conversation rejects empty and oversized messages", () => {
  assert.throws(() => answerFounderMessage(" "), /Message must contain/);
  assert.throws(() => answerFounderMessage("x".repeat(4001)), /Message must contain/);
});

test("founder conversation includes live core research counts without overstating literature", () => {
  const result = answerFounderMessage("What are we researching?", {
    research: { objectives: {}, hypotheses: {}, experiments: {}, results: {}, findings: {} },
    jobs: [],
    coreResearch: {
      cycles_completed: 4, experiments_executed: 24, verified_experiments: 20,
      last_cycle_at: "2026-12-28T10:00:00.000Z",
      literature_research: { sources_retrieved: 3 },
      capability_boundary: "Six registered synthetic experiments."
    }
  });
  assert.match(result.answer, /4 cycles/);
  assert.match(result.answer, /3 bibliographic records/);
  assert.match(result.answer, /not reviewed full-text evidence/);
  assert.ok(result.evidence.some(item => item.id === "vishn-core-status"));
});

test("founder conversation reuses the existing native dialogue engine", () => {
  const result = answerFounderMessage("Hello Vishn", {});
  assert.match(result.answer, /I am Vishn|Hello/);
  assert.equal(result.mode, "evidence_grounded_native");
});

test("founder conversation resolves short follow-ups from the previous persisted answer", () => {
  const result = answerFounderMessage("Why?", {
    previousTurns: [{ role: "assistant", content: "Four registered experiments completed.", evidence: [{ id: "cycle-4", type: "research_cycle", summary: "cycle 4" }] }]
  });
  assert.match(result.answer, /Four registered experiments completed/);
  assert.ok(result.evidence.some(item => item.id === "cycle-4"));
});
