import test from "node:test";
import assert from "node:assert/strict";
import { resolveIntelligencePolicy } from "../engine/independence-policy.js";

test("native inference never delegates to an external model", () => {
  for (const env of [{}, { ANTHROPIC_API_KEY: "present" }, { VISHN_TEACHER_AUTORUN: "true" }]) {
    const policy = resolveIntelligencePolicy(env);
    assert.equal(policy.inference.runtime, "native");
    assert.equal(policy.inference.external_model_fallback, false);
    assert.equal(policy.inference.external_model_calls, false);
  }
});

test("Claude teaching is disabled unless explicitly enabled", () => {
  const policy = resolveIntelligencePolicy({
    ANTHROPIC_API_KEY: "present",
    VISHN_TEACHER_AUTORUN: "true"
  });
  assert.equal(policy.learning.claude_teacher_enabled, false);
  assert.equal(policy.learning.claude_teacher_autorun, false);
  assert.equal(policy.learning.teacher_provider, null);
});

test("Claude can be enabled as a teacher without enabling autonomous paid calls", () => {
  const policy = resolveIntelligencePolicy({
    VISHN_CLAUDE_TEACHER_ENABLED: "true",
    ANTHROPIC_API_KEY: "present"
  });
  assert.equal(policy.learning.claude_teacher_enabled, true);
  assert.equal(policy.learning.claude_teacher_autorun, false);
  assert.equal(policy.inference.external_model_fallback, false);
});

test("Claude autonomous teaching requires both explicit switches", () => {
  const policy = resolveIntelligencePolicy({
    VISHN_CLAUDE_TEACHER_ENABLED: "true",
    VISHN_TEACHER_AUTORUN: "true"
  });
  assert.equal(policy.learning.claude_teacher_autorun, true);
  assert.equal(policy.learning.promotion_requires_independent_evaluation, true);
  assert.equal(policy.inference.runtime, "native");
});
