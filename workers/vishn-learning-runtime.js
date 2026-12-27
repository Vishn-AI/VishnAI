import { DurableObject } from "cloudflare:workers";
import {
  TrainingEngine,
  LearningStore,
  DurableObjectSqlBackend,
  TeacherProvider,
  DEFAULT_TEACHER_PROFILES,
  MANUAL_TEACHER_ID
} from "../engine/learning/index.js";
import { buildSessionInspection, summarizeSessionForList } from "../engine/learning/inspection.js";
import { GenesisWorkspace, GenesisDurableObjectSqlBackend } from "../engine/genesis-workspace.js";
import { PersistentResearchScheduler, ResearchJobSqlBackend } from "../engine/research-scheduler.js";
import { runVishnR001 } from "../research/r001-temporal-verification/benchmark.js";

const json = (value, status = 200, headers = {}) => Response.json(value, {
  status,
  headers: { "cache-control": "no-store", ...headers }
});

async function tokenMatches(expected, supplied) {
  if (typeof expected !== "string" || !expected || typeof supplied !== "string" || !supplied) return false;
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
    crypto.subtle.digest("SHA-256", encoder.encode(supplied))
  ]);
  return crypto.subtle.timingSafeEqual(left, right);
}

function requestToken(request) {
  const value = request.headers.get("authorization") || "";
  return value.startsWith("Bearer ") ? value.slice(7).trim() : "";
}

function boundedInteger(value, fallback, min, max) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.trunc(n))) : fallback;
}

export class VishnLearningKernel extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const backend = new DurableObjectSqlBackend(ctx.storage.sql);
      const store = new LearningStore(backend);
      const teachers = DEFAULT_TEACHER_PROFILES.map(profile =>
        new TeacherProvider(profile, { fetchImpl: globalThis.fetch, env })
      );
      this.research = new GenesisWorkspace(new GenesisDurableObjectSqlBackend(ctx.storage.sql), { actor: "authenticated_research_operator" });
      this.researchScheduler = new PersistentResearchScheduler({ backend: new ResearchJobSqlBackend(ctx.storage.sql), runner: runVishnR001 });
      this.engine = new TrainingEngine({
        store,
        teachers,
        budget: {
          dailyLimitUsd: Number(env.VISHN_DAILY_BUDGET_USD ?? 0.05),
          maxCallsPerDay: boundedInteger(env.VISHN_MAX_CALLS_PER_DAY, 2, 1, 10),
          maxSessionEstimatedUsd: Number(env.VISHN_SESSION_BUDGET_USD ?? 0.05),
          maxOutputTokens: boundedInteger(env.VISHN_MAX_OUTPUT_TOKENS, 800, 256, 1600)
        },
        retentionDelayMs: 24 * 60 * 60 * 1000
      });
    });
  }

  async scheduledTick() {
    await this.ready;
    const allowExternalTraining = String(this.env.VISHN_TEACHER_AUTORUN || "").toLowerCase() === "true";
    const learning = await this.engine.tickScheduler({ allowExternalTraining });
    const research = await this.researchScheduler.tick();
    return { learning, research };
  }

  async fetch(request) {
    await this.ready;
    const origin = request.headers.get("origin") || "";
    const allowedOrigin = this.env.VISHN_LEARNING_ALLOWED_ORIGIN || "https://vishn.pages.dev";
    const cors = origin === allowedOrigin ? {
      "access-control-allow-origin": allowedOrigin,
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "authorization, content-type",
      "vary": "Origin"
    } : {};
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return json({ ok: true, service: "vishn-learning-runtime" }, 200, cors);
    }

    const expected = this.env.VISHN_LEARNING_ADMIN_TOKEN;
    if (!expected) return json({ error: "Learning runtime admin token is not configured." }, 503, cors);
    if (!await tokenMatches(expected, requestToken(request))) {
      return json({ error: "Unauthorised." }, 401, cors);
    }

    if (request.method === "GET" && url.pathname === "/research") {
      return json({ workspace: this.research.snapshot(), integrity: this.research.verifyChain() }, 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/status") {
      return json({
        ...this.engine.getStatus(),
        learning_store_integrity: this.engine.store.verifyChain(),
        public_summary: this.engine.store.publicSummary(),
        external_training_enabled: String(this.env.VISHN_TEACHER_AUTORUN || "").toLowerCase() === "true"
      }, 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/sessions") {
      const limit = boundedInteger(url.searchParams.get("limit"), 30, 1, 100);
      const offset = boundedInteger(url.searchParams.get("offset"), 0, 0, 100000);
      const result = this.engine.store.listSessions({ limit, offset });
      return json({ total: result.total, items: result.items.map(summarizeSessionForList) }, 200, cors);
    }

    if (request.method === "GET" && url.pathname.startsWith("/sessions/")) {
      const id = decodeURIComponent(url.pathname.slice("/sessions/".length));
      const session = this.engine.store.getSession(id);
      if (!session) return json({ error: "Session not found." }, 404, cors);
      return json(buildSessionInspection(session), 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/capabilities") {
      return json({
        active_policy: this.engine.store.getPolicy(),
        assessments: this.engine.store.state.capability_matrix.slice(-100),
        next_target: this.engine.getStatus().next_capability_target
      }, 200, cors);
    }

    if (request.method === "POST") {
      const declaredLength = Number(request.headers.get("content-length") || 0);
      if (declaredLength > 100_000) return json({ error: "Request body exceeds 100 KB." }, 413, cors);
      let body;
      try {
        const raw = await request.text();
        if (raw.length > 100_000) return json({ error: "Request body exceeds 100 KB." }, 413, cors);
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return json({ error: "Request body must be valid JSON." }, 400, cors);
      }

      if (url.pathname === "/research/jobs") {\n        try { return json({ job: this.researchScheduler.create(body) }, 201, cors); }\n        catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }\n      }\n      const jobAction = url.pathname.match(/^\\/research\\/jobs\\/([^/]+)\\/(approve|pause|resume|cancel)$/);\n      if (jobAction) {\n        const id = decodeURIComponent(jobAction[1]);\n        try { return json({ job: this.researchScheduler[jobAction[2]](id) }, 200, cors); }\n        catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }\n      }\n      const replayAction = url.pathname.match(/^\\/research\\/runs\\/([^/]+)\\/reproduce$/);\n      if (replayAction) {\n        try { return json(await this.researchScheduler.reproduce(decodeURIComponent(replayAction[1])), 200, cors); }\n        catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }\n      }\n      const researchActions = {
        "/research/objectives": "createObjective",
        "/research/hypotheses": "registerHypothesis",
        "/research/sources": "recordSource",
        "/research/experiments": "registerExperiment",
        "/research/results": "recordResult",
        "/research/findings": "recordFinding"
      };
      if (researchActions[url.pathname]) {
        try {
          const record = this.research[researchActions[url.pathname]](body);
          return json({ record, workspace: this.research.snapshot(), integrity: this.research.verifyChain() }, 201, cors);
        } catch (error) {
          return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors);
        }
      }
      if (url.pathname === "/teach") {
        const teacherId = String(body.teacher_id || "teacher_messages_api");
        const domain = String(body.domain || this.engine.recommendNextDomain());
        try {
          const session = await this.engine.runSession({ teacherId, domain, objective: String(body.objective || "Improve held-out capability in " + domain) });
          return json(buildSessionInspection(session), 200, cors);
        } catch (error) {
          return json({ error: String(error?.message || error).slice(0, 500), code: error.code || "TEACHER_SESSION_FAILED" }, 422, cors);
        }
      }
      if (url.pathname === "/assessment") {
        try { return json(this.engine.runNativeCapabilityAssessment({ record: true, seed: body.seed }), 200, cors); }
        catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }
      }
      if (url.pathname === "/tick") {
        return json(await this.scheduledTick(), 200, cors);
      }
      if (url.pathname === "/pause") {
        return json(this.engine.setSchedulerPaused(true, String(body.reason || "Paused by authorised operator").slice(0, 240)), 200, cors);
      }
      if (url.pathname === "/resume") {
        return json(this.engine.setSchedulerPaused(false, ""), 200, cors);
      }
      if (url.pathname === "/lesson") {
        if (!body.lesson || typeof body.lesson !== "object" || Array.isArray(body.lesson)) {
          return json({ error: "lesson must be a structured lesson object." }, 400, cors);
        }
        try {
          const session = await this.engine.runSession({
            teacherId: MANUAL_TEACHER_ID,
            domain: String(body.domain || ""),
            objective: String(body.objective || "Improve the selected bounded capability"),
            manualLesson: body.lesson,
            manualCritique: body.critique ? String(body.critique).slice(0, 4000) : undefined
          });
          return json(buildSessionInspection(session), 200, cors);
        } catch (error) {
          return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors);
        }
      }
    }

    return json({ error: "Not found." }, 404, cors);
  }
}

export default {
  async scheduled(_controller, env, ctx) {
    const stub = env.LEARNING_KERNEL.getByName("vishn-learning-primary");
    ctx.waitUntil(stub.scheduledTick().catch(error => {
      console.error(JSON.stringify({
        message: "scheduled learning tick failed",
        error: String(error?.message || error).slice(0, 300)
      }));
    }));
  },
  async fetch(request, env) {
    const stub = env.LEARNING_KERNEL.getByName("vishn-learning-primary");
    try {
      return await stub.fetch(request);
    } catch (error) {
      console.error(JSON.stringify({
        message: "learning runtime request failed",
        path: new URL(request.url).pathname,
        error: String(error?.message || error).slice(0, 300)
      }));
      return json({ error: "Learning runtime temporarily unavailable." }, 500);
    }
  }
};
