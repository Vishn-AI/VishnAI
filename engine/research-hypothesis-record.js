/**
 * Build a durable hypothesis row only when an experiment supplies an explicit,
 * non-empty hypothesis statement. A verified result without a hypothesis is
 * still a valid experiment result; it must not abort the entire research cycle.
 */
export function hypothesisRecordForResult(result) {
  if (!result || result.verified !== true) return null;
  const statement = typeof result.hypothesis === "string" ? result.hypothesis.trim() : "";
  if (!statement) return null;
  return {
    statement,
    status: "supported_in_test_environment",
    evidence: result.evidence ?? {}
  };
}
