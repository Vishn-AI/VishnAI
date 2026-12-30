import { DurableObject } from "cloudflare:workers";
import { operatorPage } from "./vishn-operator-ui.js";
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
import { FounderConversationSqlBackend, answerFounderMessage } from "../engine/founder-conversation.js";
import { inspectLearningEventChain } from "../engine/learning/store.js";
import { inspectVidhRuntime } from "../engine/vidh-monitor.js";
import { scheduleNextAutonomousTick, AUTONOMOUS_TICK_INTERVAL_MS } from "../engine/learning/autonomous-clock.js";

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
    this.engine = null;
    this.learningStoreDiagnostic = null;
    this._scheduledTickInProgress = false;
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const backend = new DurableObjectSqlBackend(ctx.storage.sql);
      let store = null;
      try {
        store = new LearningStore(backend);
        this.learningStoreDiagnostic = store.verifyChain();
      } catch {
        try {
          const events = backend.loadEvents();
          const diagnosis = inspectLearningEventChain(events);
          this.learningStoreDiagnostic = diagnosis.ok
            ? { ok: false, reason: "store_initialization_failed", total_events: events.length }
            : diagnosis;
        } catch {
          this.learningStoreDiagnostic = { ok: false, reason: "learning_event_read_failed" };
        }
      }
      const teachers = DEFAULT_TEACHER_PROFILES.map(profile =>
        new TeacherProvider(profile, { fetchImpl: globalThis.fetch, env })
      );
      this.research = new GenesisWorkspace(new GenesisDurableObjectSqlBackend(ctx.storage.sql), { actor: "authenticated_research_operator" });
      this.researchScheduler = new PersistentResearchScheduler({ backend: new ResearchJobSqlBackend(ctx.storage.sql), runner: runVishnR001 });
      this.conversation = new FounderConversationSqlBackend(ctx.storage.sql);
      if (store) this.engine = new TrainingEngine({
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
    if (this._scheduledTickInProgress) {
      return { status: "skipped", reason: "autonomous_tick_already_running" };
    }
    this._scheduledTickInProgress = true;
    try {
      await this.ready;
      const allowExternalTraining = String(this.env.VISHN_TEACHER_AUTORUN || "").toLowerCase() === "true";
      const learning = this.engine
        ? await this.engine.tickScheduler({ allowExternalTraining })
        : { status: "blocked", reason: "learning_store_integrity_failure", integrity: this.learningStoreDiagnostic };
      const research = await this.researchScheduler.tick();
      if (research.run) this.persistR001Run(research.job, research.run);
      return { learning, research };
    } finally {
      this._scheduledTickInProgress = false;
      try {
        await scheduleNextAutonomousTick(this.ctx.storage);
      } catch (error) {
        console.error(JSON.stringify({
          message: "failed to schedule next autonomous learning alarm",
          error: String(error?.message || error).slice(0, 300)
        }));
      }
    }
  }

  async alarm() {
    try {
      await this.scheduledTick();
    } catch (error) {
      console.error(JSON.stringify({
        message: "autonomous learning alarm failed",
        error: String(error?.message || error).slice(0, 300)
      }));
      try {
        await scheduleNextAutonomousTick(this.ctx.storage);
      } catch (scheduleError) {
        console.error(JSON.stringify({
          message: "failed to recover autonomous learning alarm",
          error: String(scheduleError?.message || scheduleError).slice(0, 300)
        }));
      }
    }
  }

  persistR001Run(job, run) {
    const objectiveId = "obj_" + run.id;
    if (this.research.state.objectives[objectiveId]) return;
    const hypothesisId = "hyp_" + run.id;
    const experimentId = "exp_" + run.id;
    const resultId = "res_" + run.id;
    this.research.createObjective({
      id: objectiveId,
      title: "VISHN-R001: " + job.question.slice(0, 140),
      question: job.question,
      scope: job.scope,
      success_criteria: ["Persist actual baseline and candidate measurements.", "Preserve configuration and metric hashes.", "Make no superiority claim without independent review."]
    });
    this.research.registerHypothesis({
      id: hypothesisId, objective_id: objectiveId,
      statement: "An explicit evidence-obligation policy can reduce incorrect completion closures under delayed or incomplete observations.",
      null_hypothesis: "The evidence-obligation policy does not reduce incorrect closure rate relative to the registered baselines.",
      falsifier: "Held-out scenarios show no reduction or show unacceptable false nonclosure or latency costs.",
      metric: "incorrectClosureRate, falseNonclosureRate, meanVerificationLatency, computationalCostUnits",
      rationale: "Pre-registered benchmark hypothesis; generated by the research protocol, not established knowledge."
    });
    this.research.registerExperiment({
      id: experimentId, hypothesis_id: hypothesisId,
      protocol: JSON.stringify({ config: run.config, config_sha256: run.config_sha256, result_sha256: run.result_sha256, design: run.result.design }),
      baseline: "Immediate, fixed-delay, event-driven and deterministic model-based verification.",
      metrics: ["incorrectClosureRate", "falseNonclosureRate", "meanVerificationLatency", "reversalMisses", "computationalCostUnits"],
      seed_schedule: run.config.seeds,
      implementation_ref: "research/r001-temporal-verification/benchmark.js"
    });
    this.research.recordResult({
      id: resultId, experiment_id: experimentId, run_id: run.id, status: "completed",
      metrics: { rows: run.result.metrics, design: run.result.design, result_sha256: run.result_sha256 },
      evidence_refs: ["sha256:" + run.result_sha256],
      evaluator: "VISHN-R001 deterministic registered metric evaluator",
      limitations: run.result.limitations,
      verified: true
    });
    this.research.recordFinding({
      id: "finding_" + run.id, hypothesis_id: hypothesisId, status: "inconclusive",
      statement: "The benchmark run completed and its measurements are preserved. Comparative scientific conclusions require inspection, ablation and independent replication.",
      evidence_refs: [resultId], limitations: run.result.limitations
    });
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
      let coreResearch = { configured: Boolean(this.env.RESEARCH_RUNTIME), reachable: false };
      if (this.env.RESEARCH_RUNTIME) {
        try {
          const response = await this.env.RESEARCH_RUNTIME.fetch("https://vishn-core-runtime/health");
          coreResearch = { configured: true, reachable: response.ok, status: response.status };
        } catch {
          coreResearch = { configured: true, reachable: false };
        }
      }
      return json({ ok: true, service: "vishn-learning-runtime", learning_store_state: this.engine ? "healthy" : "degraded", core_research: coreResearch }, 200, cors);
    }
    if (request.method === "GET" && url.pathname === "/manifest.webmanifest") {
      return json({
        id: "/operator",
        name: "Vishn Founder Workspace",
        short_name: "Vishn",
        description: "Private research and operations workspace.",
        start_url: "/operator",
        scope: "/",
        display: "standalone",
        background_color: "#11110f",
        theme_color: "#11110f",
        icons: [{ src: "/app-icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any maskable" }]
      }, 200, { "content-type": "application/manifest+json", "cache-control": "public, max-age=3600" });
    }
    if (request.method === "GET" && url.pathname === "/app-icon.svg") {
      return new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#11110f"/><path d="M116 132h52l88 226 88-226h52L276 404h-40z" fill="#eeeade"/><path d="M214 132h84v18h-84z" fill="#c4a77b"/></svg>', { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" } });
    }
    if (request.method === "GET" && url.pathname === "/sw.js") {
      const source = `const CACHE="vishn-founder-shell-v2";self.addEventListener("install",event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(["/operator","/manifest.webmanifest","/app-icon.svg"]))));self.addEventListener("activate",event=>event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE).map(key=>caches.delete(key))))));self.addEventListener("fetch",event=>{const url=new URL(event.request.url);if(event.request.method!=="GET"||url.origin!==self.location.origin||url.pathname.startsWith("/conversation")||url.pathname.startsWith("/research")||url.pathname==="/status"||url.pathname==="/core-research")return;event.respondWith(fetch(event.request).then(response=>{if(response.ok&&["/operator","/manifest.webmanifest","/app-icon.svg"].includes(url.pathname)){const copy=response.clone();caches.open(CACHE).then(cache=>cache.put(event.request,copy))}return response}).catch(()=>caches.match(event.request).then(cached=>cached||new Response("Vishn is offline. Reconnect to access live research and persistent work.",{status:503,headers:{"content-type":"text/plain; charset=utf-8"}}))))});`;
      return new Response(source, { headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": "no-cache", "service-worker-allowed": "/" } });
    }
    if (request.method === "GET" && url.pathname === "/operator") {
      return new Response(operatorPage, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    }

    const expected = this.env.VISHN_LEARNING_ADMIN_TOKEN;
    if (!expected) return json({ error: "Learning runtime admin token is not configured." }, 503, cors);
    if (!await tokenMatches(expected, requestToken(request))) {
      return json({ error: "Unauthorised." }, 401, cors);
    }

    if (request.method === "GET" && url.pathname === "/memory") {
      if (!this.engine) return json({
        available: false,
        reason: "learning_store_integrity_failure",
        event_count: this.learningStoreDiagnostic?.total_events ?? null,
        learning_store_integrity: this.learningStoreDiagnostic,
        memory: null,
        learning_objectives: null,
        teachers: []
      }, 200, cors);
      const state = this.engine.store.state;
      const memory = state.memory || {};
      return json({
        event_count: state.event_count,
        last_hash: state.last_hash,
        memory: {
          working: memory.working || {},
          episodic: (memory.episodic || []).slice(-30),
          semantic: (memory.semantic || []).slice(-30),
          procedural: (memory.procedural || []).slice(-30),
          relational: (memory.relational || []).slice(-30),
          temporal: (memory.temporal || []).slice(-30),
          experience: (memory.experience || []).slice(-30),
          provenance: (memory.provenance || []).slice(-30)
        },
        learning_objectives: (state.objectives || []).slice(-50),
        teachers: this.engine.teacherDescriptors()
      }, 200, cors);
    }
    if (request.method === "GET" && url.pathname === "/conversation") {
      return json({ turns: this.conversation.list(boundedInteger(url.searchParams.get("limit"), 100, 1, 200)) }, 200, cors);
    }
    if (request.method === "GET" && url.pathname.startsWith("/core-research")) {
      if (!this.env.RESEARCH_RUNTIME) return json({ error: "Research runtime service binding is not configured." }, 503, cors);
      const routeMap = {
        "/core-research": ["/status", "/research/gaps"],
        "/core-research/literature": ["/research/literature"],
        "/core-research/latest": ["/research/latest"]
      };
      const paths = routeMap[url.pathname];
      if (!paths) return json({ error: "Not found." }, 404, cors);
      const results = await Promise.all(paths.map(async path => {
        const response = await this.env.RESEARCH_RUNTIME.fetch("https://vishn-core-runtime" + path);
        const data = await response.json().catch(() => ({ error: "Invalid research runtime response." }));
        return { path, status: response.status, data };
      }));
      if (results.some(item => item.status >= 500)) return json({ error: "One or more research runtime reads failed.", results }, 503, cors);
      return json({ research_runtime: results }, 200, cors);
    }
    if (request.method === "GET" && url.pathname === "/vidh/status") {
      const result = await inspectVidhRuntime(this.env.VIDH_RUNTIME);
      return json(result, result.state === "unavailable" || result.state === "not_configured" ? 503 : 200, cors);
    }
    if (request.method === "GET" && url.pathname === "/research") {
      return json({ workspace: this.research.snapshot(), integrity: this.research.verifyChain() }, 200, cors);
    }
    if (request.method === "GET" && url.pathname === "/research/jobs") {
      return json({ jobs: this.researchScheduler.list() }, 200, cors);
    }
    const jobRuns = url.pathname.match(/^\/research\/jobs\/([^/]+)\/runs$/);
    if (request.method === "GET" && jobRuns) {
      try { return json({ runs: this.researchScheduler.runs(decodeURIComponent(jobRuns[1])) }, 200, cors); }
      catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }
    }

    if (request.method === "GET" && url.pathname === "/status") {
      if (!this.engine) return json({
        runtime_state: "degraded",
        learning_store_available: false,
        learning_store_integrity: this.learningStoreDiagnostic,
        learning_store_error: "Persistent learning event chain failed verification. Learning writes and capability updates are disabled until recovery.",
        sessions_total: null,
        scheduler: { paused: true, ticks_run: 0 },
        scheduler_paused: true,
        teachers: [],
        external_training_enabled: false
      }, 200, cors);
      return json({
        ...this.engine.getStatus(),
        continuous_runtime: {
          mode: "durable_object_alarm_with_cron_watchdog",
          interval_seconds: AUTONOMOUS_TICK_INTERVAL_MS / 1000,
          next_alarm_at: await this.ctx.storage.getAlarm()
        },
        learning_store_integrity: this.engine.store.verifyChain(),
        public_summary: this.engine.store.publicSummary(),
        external_training_enabled: String(this.env.VISHN_TEACHER_AUTORUN || "").toLowerCase() === "true"
      }, 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/sessions") {
      if (!this.engine) return json({ error: "Learning store is in read-only integrity recovery mode.", integrity: this.learningStoreDiagnostic }, 503, cors);
      const limit = boundedInteger(url.searchParams.get("limit"), 30, 1, 100);
      const offset = boundedInteger(url.searchParams.get("offset"), 0, 0, 100000);
      const result = this.engine.store.listSessions({ limit, offset });
      return json({ total: result.total, items: result.items.map(summarizeSessionForList) }, 200, cors);
    }

    if (request.method === "GET" && url.pathname.startsWith("/sessions/")) {
      if (!this.engine) return json({ error: "Learning store is in read-only integrity recovery mode.", integrity: this.learningStoreDiagnostic }, 503, cors);
      const id = decodeURIComponent(url.pathname.slice("/sessions/".length));
      const session = this.engine.store.getSession(id);
      if (!session) return json({ error: "Session not found." }, 404, cors);
      return json(buildSessionInspection(session), 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/capabilities") {
      if (!this.engine) return json({ error: "Learning store is in read-only integrity recovery mode.", integrity: this.learningStoreDiagnostic }, 503, cors);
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

      if (!this.engine && ["/teach", "/assessment", "/pause", "/resume", "/lesson"].includes(url.pathname)) {
        return json({
          error: "Learning writes are disabled while the persistent event chain is in read-only recovery mode.",
          integrity: this.learningStoreDiagnostic
        }, 503, cors);
      }

      if (url.pathname === "/conversation") {
        try {
          let coreResearch = null;
          if (this.env.RESEARCH_RUNTIME) {
            const response = await this.env.RESEARCH_RUNTIME.fetch("https://vishn-core-runtime/status");
            if (response.ok) coreResearch = await response.json();
          }
          const result = answerFounderMessage(body.message, {
            research: this.research.snapshot(),
            jobs: this.researchScheduler.list(),
            learningStatus: this.engine?.getStatus() || { scheduler: { paused: true, ticks_run: 0 }, teachers: [] },
            capabilities: { assessments: this.engine ? this.engine.store.state.capability_matrix.slice(-100) : [] },
            coreResearch,
            previousTurns: this.conversation.list(20)
          });
          const at = new Date().toISOString();
          const userTurn = this.conversation.append({ id: crypto.randomUUID(), role: "user", content: body.message.trim(), created_at: at, evidence: [] });
          const assistantTurn = this.conversation.append({ id: crypto.randomUUID(), role: "assistant", content: result.answer, created_at: result.generated_at, evidence: result.evidence });
          return json({ user: userTurn, assistant: assistantTurn, mode: result.mode, limitations: result.limitations }, 200, cors);
        } catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }
      }
      if (url.pathname === "/research/jobs") {
        try { return json({ job: this.researchScheduler.create(body) }, 201, cors); }
        catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }
      }
      const jobAction = url.pathname.match(/^\/research\/jobs\/([^/]+)\/(approve|pause|resume|cancel)$/);
      if (jobAction) {
        const id = decodeURIComponent(jobAction[1]);
        try { return json({ job: this.researchScheduler[jobAction[2]](id) }, 200, cors); }
        catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }
      }
      const replayAction = url.pathname.match(/^\/research\/runs\/([^/]+)\/reproduce$/);
      if (replayAction) {
        try { return json(await this.researchScheduler.reproduce(decodeURIComponent(replayAction[1])), 200, cors); }
        catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }
      }
      const researchActions = {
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
