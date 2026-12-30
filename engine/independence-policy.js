/**
 * Runtime boundary for independent Vishn intelligence.
 *
 * Production inference is always native. Claude is an optional, explicitly
 * enabled training teacher; its output is untrusted training input and can
 * never become an inference fallback.
 */
export function resolveIntelligencePolicy(env = {}) {
  const claudeTeacherEnabled = String(env.VISHN_CLAUDE_TEACHER_ENABLED || "").toLowerCase() === "true";
  const teacherAutorunRequested = String(env.VISHN_TEACHER_AUTORUN || "").toLowerCase() === "true";

  return Object.freeze({
    inference: Object.freeze({
      owner: "vishn",
      runtime: "native",
      external_model_fallback: false,
      external_model_calls: false
    }),
    learning: Object.freeze({
      native_curriculum: true,
      claude_teacher_enabled: claudeTeacherEnabled,
      claude_teacher_autorun: claudeTeacherEnabled && teacherAutorunRequested,
      teacher_provider: claudeTeacherEnabled ? "anthropic_claude" : null,
      promotion_requires_independent_evaluation: true
    })
  });
}
