const ENDPOINTS = Object.freeze({
  health: "/api/health",
  runtime: "/api/runtime/status",
  operations: "/api/reports/summary"
});

async function readJson(binding, path) {
  const response = await binding.fetch("https://vidh-internal" + path, { method: "GET" });
  let body = null;
  try { body = await response.json(); } catch { /* malformed payload remains unavailable */ }
  return { ok: response.ok, status: response.status, body };
}

const finite = value => Number.isFinite(Number(value)) ? Number(value) : null;
const count = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0;

/**
 * Read-only, privacy-preserving health summary for the existing VIDH Worker.
 * Never returns customer records, credentials, raw errors, or responsibility titles.
 */
export async function inspectVidhRuntime(binding, { clock = () => new Date() } = {}) {
  const now = clock();
  const observedAt = (now instanceof Date ? now : new Date(now)).toISOString();
  if (!binding || typeof binding.fetch !== "function") {
    return { service: "VIDH", state: "not_configured", observed_at: observedAt, reason: "service_binding_missing" };
  }

  const settled = await Promise.allSettled(
    Object.values(ENDPOINTS).map(path => readJson(binding, path))
  );
  const [healthResult, runtimeResult, operationsResult] = settled.map(result =>
    result.status === "fulfilled" ? result.value : { ok: false, status: 0, body: null }
  );

  const health = healthResult.body || {};
  const runtime = runtimeResult.body || {};
  const summary = operationsResult.body || {};
  const counts = summary.counts && typeof summary.counts === "object" ? summary.counts : {};

  const healthOk = healthResult.ok && health.ok === true;
  const runtimeOk = runtimeResult.ok && runtime.running === true;
  const allEndpointsOk = settled.every(result => result.status === "fulfilled" && result.value.ok);
  const state = healthOk && runtimeOk && allEndpointsOk ? "healthy"
    : healthOk || runtimeOk ? "degraded" : "unavailable";

  return {
    service: "VIDH",
    state,
    observed_at: observedAt,
    health: {
      available: healthOk,
      persistence: typeof health.persistence === "string" ? health.persistence : null,
      model_free: health.modelFree === true,
      email_delivery_configured: health.emailDeliveryConfigured === true
    },
    runtime: {
      running: runtime.running === true,
      last_cycle_at: typeof runtime.lastCycleAt === "string" ? runtime.lastCycleAt : null,
      next_cycle_at: typeof runtime.nextCycleAt === "string" ? runtime.nextCycleAt : null,
      has_recent_error: Boolean(runtime.lastError),
      external_actions_require_approval: runtime.externalActionsRequireApproval === true
    },
    operations: {
      total_responsibilities: count(summary.totalResponsibilities),
      counts: {
        active: count(counts.active),
        blocked: count(counts.blocked),
        awaiting_approval: count(counts.awaiting_approval),
        completed: count(counts.completed),
        failed: count(counts.failed),
        cancelled: count(counts.cancelled)
      }
    },
    endpoints: {
      health: healthResult.status,
      runtime: runtimeResult.status,
      operations: operationsResult.status
    }
  };
}
