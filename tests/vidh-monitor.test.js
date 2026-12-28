import test from "node:test";
import assert from "node:assert/strict";
import { inspectVidhRuntime } from "../engine/vidh-monitor.js";

const fixedClock = () => new Date("2026-12-28T12:00:00.000Z");

function bindingFor(routes) {
  return {
    async fetch(input) {
      const path = new URL(input).pathname;
      const route = routes[path];
      if (!route) return Response.json({ error: "missing" }, { status: 404 });
      return Response.json(route.body, { status: route.status ?? 200 });
    }
  };
}

test("VIDH monitor returns a healthy privacy-preserving operational summary", async () => {
  const binding = bindingFor({
    "/api/health": { body: { ok: true, service: "legacy-internal-name", persistence: "durable-object-sqlite", modelFree: true, emailDeliveryConfigured: false } },
    "/api/runtime/status": { body: { running: true, lastCycleAt: "2026-12-28T11:00:00.000Z", nextCycleAt: null, lastError: null, externalActionsRequireApproval: true } },
    "/api/reports/summary": { body: { totalResponsibilities: 7, counts: { active: 2, blocked: 1, awaiting_approval: 1, completed: 2, failed: 1, cancelled: 0 }, recentChanges: [{ responsibilityTitle: "PRIVATE CUSTOMER DATA" }] } }
  });

  const result = await inspectVidhRuntime(binding, { clock: fixedClock });
  assert.equal(result.state, "healthy");
  assert.equal(result.service, "VIDH");
  assert.equal(result.operations.total_responsibilities, 7);
  assert.equal(result.operations.counts.failed, 1);
  assert.equal(result.runtime.external_actions_require_approval, true);
  assert.equal(JSON.stringify(result).includes("PRIVATE CUSTOMER DATA"), false);
  assert.equal(JSON.stringify(result).includes("legacy-internal-name"), false);
  assert.equal(result.observed_at, "2026-12-28T12:00:00.000Z");
});

test("VIDH monitor marks partial endpoint failure as degraded", async () => {
  const binding = bindingFor({
    "/api/health": { body: { ok: true, persistence: "durable-object-sqlite" } },
    "/api/runtime/status": { status: 503, body: { running: false } },
    "/api/reports/summary": { body: { totalResponsibilities: 0, counts: {} } }
  });
  const result = await inspectVidhRuntime(binding, { clock: fixedClock });
  assert.equal(result.state, "degraded");
  assert.equal(result.runtime.running, false);
  assert.equal(result.endpoints.runtime, 503);
});

test("VIDH monitor fails closed when binding is missing", async () => {
  const result = await inspectVidhRuntime(null, { clock: fixedClock });
  assert.equal(result.state, "not_configured");
  assert.equal(result.reason, "service_binding_missing");
});

test("VIDH monitor reports unavailable when all service reads fail", async () => {
  const binding = { async fetch() { throw new Error("internal detail must not escape"); } };
  const result = await inspectVidhRuntime(binding, { clock: fixedClock });
  assert.equal(result.state, "unavailable");
  assert.equal(JSON.stringify(result).includes("internal detail"), false);
});
