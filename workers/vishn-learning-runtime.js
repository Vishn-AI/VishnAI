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
import { independentlyEvaluateR001 } from "../research/r001-temporal-verification/independent-evaluator.js";
import { createFounderResearchJob, downshiftStaleFounderR001ToPilot, ensureGenesisRecordsForJob, parseFounderResearchCommand } from "../engine/founder-research.js";
import { FounderConversationSqlBackend, answerFounderMessage } from "../engine/founder-conversation.js";
import { inspectLearningEventChain } from "../engine/learning/store.js";
import { inspectVidhRuntime } from "../engine/vidh-monitor.js";
import { scheduleNextAutonomousTick, AUTONOMOUS_TICK_INTERVAL_MS } from "../engine/learning/autonomous-clock.js";
import { resolveIntelligencePolicy } from "../engine/independence-policy.js";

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
    this.learningStore = null;
    this.learningReady = null;
    this.learningBackendTableName = null;
    this.learningRecoveryBoundary = null;
    // Keep autonomous research startup independent from the damaged learning
    // event chain. The research path must not spend its execution budget
    // repeatedly reconstructing a learning store that is already known to be
    // in read-only recovery mode.
    this.ready = ctx.blockConcurrencyWhile(async () => {
      this.research = new GenesisWorkspace(new GenesisDurableObjectSqlBackend(ctx.storage.sql), { actor: "authenticated_research_operator" });
      this.researchScheduler = new PersistentResearchScheduler({
        backend: new ResearchJobSqlBackend(ctx.storage.sql),
        runner: runVishnR001,
        evaluator: independentlyEvaluateR001,
        maxDailyRuns: 3,
        leaseTimeoutMs: 60000
      });
      this.conversation = new FounderConversationSqlBackend(ctx.storage.sql);
      this.ensureBootstrapResearch();
      // Bootstrap the durable alarm on first activation. Without this, the
      // autonomous loop only starts after an operator manually calls /tick.
      // Preserve an existing alarm so ordinary isolate restarts do not defer it.
      if (await ctx.storage.getAlarm() === null) {
        await scheduleNextAutonomousTick(ctx.storage);
      }
    });
  }

  async ensureLearningEngine() {
    await this.ready;
    this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS vishn_learning_recovery_boundaries (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL, last_verified_seq INTEGER NOT NULL, first_unverified_seq INTEGER NOT NULL, original_event_count INTEGER NOT NULL, original_rows_sha256 TEXT NOT NULL, sqlite_export_sha256 TEXT NOT NULL, original_hash_at_first_unverified TEXT NOT NULL, recovered_hash_at_first_unverified TEXT NOT NULL, original_tail_hash TEXT NOT NULL, recovered_tail_hash TEXT NOT NULL, method TEXT NOT NULL, notes TEXT NOT NULL)");
    const boundary = this.ctx.storage.sql.exec("SELECT * FROM vishn_learning_recovery_boundaries WHERE status = 'verified' ORDER BY created_at DESC LIMIT 1").toArray()[0] || null;
    const tableName = boundary ? "vishn_learning_events_recovered" : "vishn_learning_events";
    if (this.learningBackendTableName && this.learningBackendTableName !== tableName) {
      // A verified recovery boundary has been installed since the last
      // initialization. Re-open the engine against the recovered copy.
      this.engine = null;
      this.learningStore = null;
      this.learningStoreDiagnostic = null;
      this.learningReady = null;
    }
    this.learningBackendTableName = tableName;
    this.learningRecoveryBoundary = boundary;
    const recoveredCount = boundary
      ? this.ctx.storage.sql.exec("SELECT seq FROM vishn_learning_events_recovered ORDER BY seq ASC").toArray().length
      : null;
    if (boundary && this.learningStoreDiagnostic?.reason === "recovered_journal_count_mismatch" && recoveredCount >= boundary.original_event_count) {
      this.learningStoreDiagnostic = null;
      this.learningReady = null;
    }
    if (this.engine || this.learningStoreDiagnostic) return this.engine;
    if (!this.learningReady) {
      this.learningReady = (async () => {
        const backend = new DurableObjectSqlBackend(this.ctx.storage.sql, { tableName });
        if (boundary) {
          if (recoveredCount < boundary.original_event_count) {
            this.learningStoreDiagnostic = {
              ok: false,
              reason: "recovered_journal_count_mismatch",
              expected_events: boundary.original_event_count,
              recovered_events: recoveredCount
            };
            return;
          }
        }
        let store = null;
        try {
          store = new LearningStore(backend);
          this.learningStore = store;
          this.learningStoreDiagnostic = store.verifyChain();
        } catch (error) {
          this.learningStore = null;
          try {
            const events = backend.loadEvents();
            const diagnosis = inspectLearningEventChain(events);
            this.learningStoreDiagnostic = diagnosis.ok
              ? { ok: false, reason: "store_initialization_failed", total_events: events.length, initialization_error: String(error?.message || error).slice(0, 240) }
              : diagnosis;
          } catch {
            this.learningStoreDiagnostic = { ok: false, reason: "learning_event_read_failed", initialization_error: String(error?.message || error).slice(0, 240) };
          }
        }
        if (store) {
          const intelligencePolicy = resolveIntelligencePolicy(this.env);
          const claudeProfile = intelligencePolicy.learning.claude_teacher_enabled
            ? DEFAULT_TEACHER_PROFILES.find(profile => profile.kind === "anthropic_messages")
            : null;
          const teachers = claudeProfile
            ? [new TeacherProvider(claudeProfile, { fetchImpl: globalThis.fetch, env: this.env })]
            : [];
          this.engine = new TrainingEngine({
            store,
            teachers,
            budget: {
              dailyLimitUsd: Number(this.env.VISHN_DAILY_BUDGET_USD ?? 0.05),
              maxCallsPerDay: boundedInteger(this.env.VISHN_MAX_CALLS_PER_DAY, 2, 1, 10),
              maxSessionEstimatedUsd: Number(this.env.VISHN_SESSION_BUDGET_USD ?? 0.05),
              maxOutputTokens: boundedInteger(this.env.VISHN_MAX_OUTPUT_TOKENS, 800, 256, 1600)
            },
            retentionDelayMs: 24 * 60 * 60 * 1000
          });
        }
      })().catch(error => {
        this.learningStoreDiagnostic = {
          ok: false,
          reason: "learning_store_initialization_failed",
          initialization_error: String(error?.message || error).slice(0, 240)
        };
      });
    }
    await this.learningReady;
    return this.engine;
  }

  ensureBootstrapResearch() {
    const objectiveId = "obj_vishn_foundation_r001";
    if (this.research.state.objectives[objectiveId]) return { status: "already_registered" };
    const created = createFounderResearchJob({
      research: this.research,
      scheduler: this.researchScheduler,
      ids: {
        objective_id: objectiveId,
        hypothesis_id: "hyp_vishn_foundation_r001",
        experiment_id: "exp_vishn_foundation_r001"
      },
      founderNote: "Founder-authorised initial execution requested in the Vishn Foundation first-complete-execution-loop brief."
    });
    this.researchScheduler.approve(created.job.id, "founder_explicit_request", "bounded_r001_replication_chain");
    if (this.conversation.list(1).length === 0) {
      const at = new Date().toISOString();
      this.conversation.append({
        id: crypto.randomUUID(),
        role: "user",
        content: "Founder instruction imported from the current foundation brief: establish one complete pathway from founder intent through a persistent research objective, authorised remote execution, an actual experiment, independent evaluation, a verified execution record and the next eligible investigation.",
        created_at: at,
        evidence: []
      });
      this.conversation.append({
        id: crypto.randomUUID(),
        role: "assistant",
        content: "Registered the initial VISHN-R001 objective, falsifiable hypothesis and bounded experiment protocol. The first run is authorised by the founder's explicit request. Scientific conclusions remain inconclusive unless separately supported by evidence.",
        created_at: at,
        evidence: [
          { id: created.objective.id, type: "genesis_objective", summary: created.objective.title },
          { id: created.job.id, type: "research_job", summary: "founder-authorised initial run" }
        ]
      });
    }
    return { status: "registered_and_authorised", job_id: created.job.id };
  }

  async acquireResearchTickLease() {
    return this.ctx.storage.transaction(async transaction => {
      const now = Date.now();
      const current = await transaction.get("research_tick_lease");
      if (current && Number(current.lease_until) > now) return null;
      const lease = {
        id: crypto.randomUUID(),
        acquired_at: now,
        lease_until: now + 120000
      };
      await transaction.put("research_tick_lease", lease);
      return lease;
    });
  }

  async releaseResearchTickLease(lease) {
    if (!lease?.id) return;
    await this.ctx.storage.transaction(async transaction => {
      const current = await transaction.get("research_tick_lease");
      if (current?.id === lease.id) await transaction.delete("research_tick_lease");
    });
  }

  async scheduledTick() {
    const tickLease = await this.acquireResearchTickLease();
    if (!tickLease) {
      return { status: "skipped", reason: "another_research_tick_holds_the_durable_lease" };
    }
    let pilotMigration = null;
    let learning = null;
    let recoveredArtifacts = [];
    try {
      await this.ready;
      // Initialise the native learner inside the durable alarm path. Without
      // this, scheduled ticks record research but never start native learning
      // unless a separate operator endpoint happened to initialise the engine.
      await this.ensureLearningEngine();
      pilotMigration = downshiftStaleFounderR001ToPilot({
        research: this.research,
        scheduler: this.researchScheduler,
        now: new Date().toISOString(),
        leaseTimeoutMs: this.researchScheduler.leaseTimeoutMs
      });
      const allowExternalTraining = resolveIntelligencePolicy(this.env).learning.claude_teacher_autorun;
      learning = this.engine
        ? await this.engine.tickScheduler({ allowExternalTraining })
        : { status: this.learningStoreDiagnostic ? "blocked" : "deferred", reason: this.learningStoreDiagnostic ? "learning_store_integrity_failure" : "learning_engine_not_initialized", integrity: this.learningStoreDiagnostic };
      for (const job of this.researchScheduler.list()) {
        if (!job.config?.genesis) continue;
        ensureGenesisRecordsForJob({ research: this.research, job });
        for (const run of this.researchScheduler.runs(job.id)) {
          const resultMissing = !this.research.state.results["res_" + run.id];
          const findingMissing = !this.research.state.findings["finding_" + run.id];
          const followupMissing = run.verification?.verified === true && !this.research.state.objectives["obj_replication_" + run.id];
          if (resultMissing || findingMissing || followupMissing) {
            recoveredArtifacts.push(this.persistR001Run(job, run));
          }
        }
      }
      const research = await this.researchScheduler.tick();
      if (research.run) this.persistR001Run(research.job, research.run);
      const receipt = {
        at: new Date().toISOString(),
        status: research.status,
        job_id: research.job?.id || null,
        run_id: research.run?.id || null,
        verified: research.run?.verification?.verified === true,
        run_status: research.run?.status || null,
        pilot_migration: pilotMigration?.status || null,
        learning_status: learning?.status || "not_started",
        recovered_artifacts: recoveredArtifacts.length,
        next_action: research.job?.next_action || null
      };
      await this.ctx.storage.put("last_research_tick", receipt);
      return { learning, research, recovered_artifacts: recoveredArtifacts, pilot_migration: pilotMigration, receipt };
    } catch (error) {
      const receipt = {
        at: new Date().toISOString(),
        status: "failed",
        error: String(error?.message || error).slice(0, 300),
        pilot_migration: pilotMigration?.status || null,
        learning_status: learning?.status || "not_started",
        recovered_artifacts: recoveredArtifacts.length
      };
      try { await this.ctx.storage.put("last_research_tick", receipt); } catch {}
      throw error;
    } finally {
      try {
        await this.releaseResearchTickLease(tickLease);
      } catch (error) {
        console.error(JSON.stringify({
          message: "failed to release durable research tick lease",
          error: String(error?.message || error).slice(0, 300)
        }));
      }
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
    const refs = job.config?.genesis;
    if (!refs?.objective_id || !refs?.hypothesis_id || !refs?.experiment_id) {
      console.error(JSON.stringify({ message: "R001 run lacks linked Genesis records; refusing to claim learning.", run_id: run.id }));
      return { status: "unlinked_run_rejected", run_id: run.id };
    }
    const resultId = "res_" + run.id;
    const findingId = "finding_" + run.id;
    const verified = run.verification?.verified === true;
    const resultStatus = run.status === "failed" ? "failed" : verified ? "completed" : "inconclusive";
    const resultMetrics = run.result?.metrics || {};
    const design = run.result?.design || { seeds: run.config.seeds, scenariosPerSeed: run.config.scenariosPerSeed, maxTime: run.config.maxTime };
    const limitations = [
      ...(Array.isArray(run.result?.limitations) ? run.result.limitations : []),
      "Independent evaluation verifies aggregate metric recomputation only; it does not establish causal validity, superiority or general intelligence.",
      ...(verified ? [] : ["The independent evaluator did not verify this run. No learning or capability-improvement claim is accepted."])
    ];
    if (!this.research.state.results[resultId]) {
      this.research.recordResult({
        id: resultId,
        experiment_id: refs.experiment_id,
        run_id: run.id,
        status: resultStatus,
        metrics: {
          rows: resultMetrics,
          design,
          config_sha256: run.config_sha256,
          result_sha256: run.result_sha256,
          verification: run.verification || { verified: false, reason: "not_evaluated" },
          execution_profile: run.execution_profile || null
        },
        evidence_refs: ["sha256:" + run.result_sha256],
        evaluator: run.verification?.evaluator || "not_run",
        limitations,
        verified
      });
    }
    if (!this.research.state.findings[findingId]) {
      this.research.recordFinding({
        id: findingId,
        hypothesis_id: refs.hypothesis_id,
        status: "inconclusive",
        statement: verified
          ? "The independent evaluator reproduced the registered aggregate metrics. This verifies execution and metric integrity only; the scientific hypothesis remains inconclusive pending ablation and independent replication."
          : "The execution artifact was preserved, but independent evaluation did not verify it. No learning claim is accepted.",
        evidence_refs: [resultId],
        limitations
      });
    }

    if (verified && run.status === "completed") {
      const maxSeed = Math.max(...run.config.seeds);
      const seeds = Array.from({ length: 5 }, (_, index) => ((maxSeed + 1009 * (index + 1)) % 2147483646) + 1);
      const followupIds = {
        objective_id: "obj_replication_" + run.id,
        hypothesis_id: "hyp_replication_" + run.id,
        experiment_id: "exp_replication_" + run.id
      };
      const existingFollowup = this.researchScheduler.list().find(item => item.config?.genesis?.objective_id === followupIds.objective_id);
      if (existingFollowup) {
        if (existingFollowup.status === "awaiting_approval" || existingFollowup.status === "paused") {
          this.researchScheduler.approve(existingFollowup.id, "founder_authorised_replication_chain", "bounded_r001_replication_chain");
        }
      } else if (!this.research.state.objectives[followupIds.objective_id]) {
        const followup = createFounderResearchJob({
          research: this.research,
          scheduler: this.researchScheduler,
          ids: followupIds,
          seeds,
          scenariosPerSeed: run.config.scenariosPerSeed,
          maxTime: run.config.maxTime,
          followupOf: run.id,
          founderNote: "Automatically queued disjoint-seed replication after independently verified run " + run.id + ". This remains within the founder-authorised bounded R001 replication chain."
        });
        this.researchScheduler.approve(followup.job.id, "founder_authorised_replication_chain", "bounded_r001_replication_chain");
      }
    }
    return { status: "recorded", result_id: resultId, verified, followup_queued: verified };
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
      await this.ensureLearningEngine();
      let coreResearch = { configured: Boolean(this.env.RESEARCH_RUNTIME), reachable: false };
      if (this.env.RESEARCH_RUNTIME) {
        try {
          const response = await this.env.RESEARCH_RUNTIME.fetch("https://vishn-core-runtime/health");
          coreResearch = { configured: true, reachable: response.ok, status: response.status };
        } catch {
          coreResearch = { configured: true, reachable: false };
        }
      }
      const jobs = this.researchScheduler.list();
      const runs = jobs.flatMap(job => this.researchScheduler.runs(job.id)).sort((a, b) => b.created_at.localeCompare(a.created_at));
      const verifiedResults = Object.values(this.research.state.results).filter(item => item.verified === true && item.status === "completed");
      const latestRun = runs[0] || null;
      const jobStatusCounts = jobs.reduce((counts, job) => {
        counts[job.status] = (counts[job.status] || 0) + 1;
        return counts;
      }, {});
      const latestJob = jobs[0] || null;
      if (this.learningStore) this.learningStoreDiagnostic = this.learningStore.verifyChain();
      const researchProof = {
        genesis_chain_valid: this.research.verifyChain().ok,
        objectives: Object.keys(this.research.state.objectives).length,
        hypotheses: Object.keys(this.research.state.hypotheses).length,
        experiments: Object.keys(this.research.state.experiments).length,
        results: Object.keys(this.research.state.results).length,
        verified_execution_records: verifiedResults.length,
        inconclusive_findings: Object.values(this.research.state.findings).filter(item => item.status === "inconclusive").length,
        runs_in_last_24h: this.researchScheduler.backend.countRunsSince(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()),
        max_runs_per_24h: this.researchScheduler.maxDailyRuns,
        latest_run: latestRun ? {
          id: latestRun.id,
          status: latestRun.status,
          verified: latestRun.verification?.verified === true,
          evaluator: latestRun.verification?.evaluator || "not_run",
          created_at: latestRun.created_at,
          result_sha256: latestRun.result_sha256
        } : null,
        job_status_counts: jobStatusCounts,
        latest_job: latestJob ? {
          id: latestJob.id,
          status: latestJob.status,
          runs_used: latestJob.runs_used,
          budget_runs: latestJob.budget_runs,
          attempts: latestJob.attempts,
          started_at: latestJob.started_at || null,
          updated_at: latestJob.updated_at || null,
          authorization_present: Boolean(latestJob.config?.authorization?.principal && latestJob.config?.authorization?.scope),
          experiment_id: latestJob.config?.genesis?.experiment_id || null,
          seeds_count: Array.isArray(latestJob.config?.seeds) ? latestJob.config.seeds.length : null,
          scenarios_per_seed: latestJob.config?.scenariosPerSeed ?? null,
          last_error: latestJob.last_error ? String(latestJob.last_error).slice(0, 240) : null,
          next_action: String(latestJob.next_action || "").slice(0, 240)
        } : null,
        last_research_tick: await this.ctx.storage.get("last_research_tick") || null,
        learning_store_diagnostic: this.learningStoreDiagnostic ? {
          ok: this.learningStoreDiagnostic.ok === true,
          reason: this.learningStoreDiagnostic.reason || null,
          broken_at_seq: this.learningStoreDiagnostic.broken_at_seq || null,
          verified_events: this.learningStoreDiagnostic.verified_events ?? null,
          initialization_error: this.learningStoreDiagnostic.initialization_error ? String(this.learningStoreDiagnostic.initialization_error).slice(0, 240) : null
        } : null,
        learning_recovery_boundary: this.learningRecoveryBoundary ? {
          id: this.learningRecoveryBoundary.id,
          created_at: this.learningRecoveryBoundary.created_at,
          last_verified_seq: this.learningRecoveryBoundary.last_verified_seq,
          first_unverified_seq: this.learningRecoveryBoundary.first_unverified_seq,
          original_event_count: this.learningRecoveryBoundary.original_event_count,
          original_rows_sha256: this.learningRecoveryBoundary.original_rows_sha256,
          sqlite_export_sha256: this.learningRecoveryBoundary.sqlite_export_sha256,
          original_hash_at_first_unverified: this.learningRecoveryBoundary.original_hash_at_first_unverified,
          recovered_hash_at_first_unverified: this.learningRecoveryBoundary.recovered_hash_at_first_unverified,
          original_tail_hash: this.learningRecoveryBoundary.original_tail_hash,
          recovered_tail_hash: this.learningRecoveryBoundary.recovered_tail_hash,
          method: this.learningRecoveryBoundary.method
        } : null,
        next_job_status: jobs.find(job => job.status === "approved")?.status || jobs.find(job => job.status === "awaiting_approval")?.status || "none"
      };
      return json({ ok: true, service: "vishn-learning-runtime", learning_store_state: this.engine ? "healthy" : this.learningStoreDiagnostic ? "degraded" : "not_initialized", core_research: coreResearch, research_proof: researchProof }, 200, cors);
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

    if (request.method === "GET" && url.pathname === "/learning/journal/export") {
      // Read-only recovery export. Preserve each SQLite row's exact stored
      // data_json text and stored hashes; never rewrite or re-hash history here.
      const rows = this.ctx.storage.sql.exec(
        "SELECT seq, id, type, at, actor, data_json, prev_hash, hash FROM vishn_learning_events ORDER BY seq ASC"
      ).toArray();
      let integrity = null;
      let parseError = null;
      try {
        const events = rows.map(row => ({
          seq: row.seq, id: row.id, type: row.type, at: row.at, actor: row.actor,
          data: JSON.parse(row.data_json), prev_hash: row.prev_hash, hash: row.hash
        }));
        integrity = inspectLearningEventChain(events);
      } catch (error) {
        parseError = String(error?.message || error).slice(0, 300);
      }
      const serialized = JSON.stringify(rows);
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(serialized));
      const exportSha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      return json({
        format: "vishn-learning-journal-raw-sqlite-rows-v1",
        exported_at: new Date().toISOString(),
        record_count: rows.length,
        raw_row_sha256: exportSha256,
        integrity,
        parse_error: parseError,
        rows
      }, 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/memory") {
      await this.ensureLearningEngine();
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
      await this.ensureLearningEngine();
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
        research_scheduler: {
          max_daily_runs: this.researchScheduler.maxDailyRuns,
          lease_timeout_seconds: this.researchScheduler.leaseTimeoutMs / 1000,
          runs_in_last_24h: this.researchScheduler.backend.countRunsSince(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()),
          execution_scope: "registered VISHN-R001 only"
        },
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
      await this.ensureLearningEngine();
      if (!this.engine) return json({ error: "Learning store is in read-only integrity recovery mode.", integrity: this.learningStoreDiagnostic }, 503, cors);
      const limit = boundedInteger(url.searchParams.get("limit"), 30, 1, 100);
      const offset = boundedInteger(url.searchParams.get("offset"), 0, 0, 100000);
      const result = this.engine.store.listSessions({ limit, offset });
      return json({ total: result.total, items: result.items.map(summarizeSessionForList) }, 200, cors);
    }

    if (request.method === "GET" && url.pathname.startsWith("/sessions/")) {
      await this.ensureLearningEngine();
      if (!this.engine) return json({ error: "Learning store is in read-only integrity recovery mode.", integrity: this.learningStoreDiagnostic }, 503, cors);
      const id = decodeURIComponent(url.pathname.slice("/sessions/".length));
      const session = this.engine.store.getSession(id);
      if (!session) return json({ error: "Session not found." }, 404, cors);
      return json(buildSessionInspection(session), 200, cors);
    }

    if (request.method === "GET" && url.pathname === "/capabilities") {
      await this.ensureLearningEngine();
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

      if (["/teach", "/assessment", "/pause", "/resume", "/lesson"].includes(url.pathname)) await this.ensureLearningEngine();
      if (!this.engine && ["/teach", "/assessment", "/pause", "/resume", "/lesson"].includes(url.pathname)) {
        return json({
          error: "Learning writes are disabled while the persistent event chain is in read-only recovery mode.",
          integrity: this.learningStoreDiagnostic
        }, 503, cors);
      }

      if (url.pathname === "/conversation") {
        try {
          const researchCommand = parseFounderResearchCommand(body.message);
          if (researchCommand.kind === "unsupported") {
            const at = new Date().toISOString();
            const userTurn = this.conversation.append({ id: crypto.randomUUID(), role: "user", content: body.message.trim(), created_at: at, evidence: [] });
            const assistantTurn = this.conversation.append({ id: crypto.randomUUID(), role: "assistant", content: researchCommand.message + " Use the explicit command: research R001: <your research context>. The registered benchmark and its limitations will be shown before approval.", created_at: at, evidence: [] });
            return json({ user: userTurn, assistant: assistantTurn, mode: "unsupported_research_request" }, 422, cors);
          }
          if (researchCommand.kind === "r001") {
            const created = createFounderResearchJob({ research: this.research, scheduler: this.researchScheduler, founderNote: researchCommand.note || "Founder requested VISHN-R001 from the private conversation." });
            const at = new Date().toISOString();
            const userTurn = this.conversation.append({ id: crypto.randomUUID(), role: "user", content: body.message.trim(), created_at: at, evidence: [] });
            const assistantTurn = this.conversation.append({ id: crypto.randomUUID(), role: "assistant", content: "Registered " + created.experiment.id + " under persistent objective " + created.objective.id + ". The job is awaiting explicit founder approval. It will execute only the registered bounded R001 benchmark; no arbitrary code or external side effects are permitted.", created_at: at, evidence: [{ id: created.objective.id, type: "genesis_objective", summary: created.objective.title }, { id: created.job.id, type: "research_job", summary: created.job.status }] });
            return json({ user: userTurn, assistant: assistantTurn, objective: created.objective, hypothesis: created.hypothesis, experiment: created.experiment, job: created.job, mode: "research_intent_registered" }, 201, cors);
          }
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
        try {
          if (body.experiment_id !== "VISHN-R001") throw new Error("Only VISHN-R001 is currently registered for remote execution.");
          const created = createFounderResearchJob({ research: this.research, scheduler: this.researchScheduler, founderNote: [body.question, body.scope].filter(value => typeof value === "string" && value.trim()).join(" | ").slice(0, 1200) || "Founder-created R001 objective", seeds: body.config?.seeds || [11], scenariosPerSeed: Number(body.config?.scenariosPerSeed ?? 20), maxTime: Number(body.config?.maxTime ?? 8) });
          return json(created, 201, cors);
        } catch (error) { return json({ error: String(error?.message || error).slice(0, 500) }, 422, cors); }
      }
      const jobAction = url.pathname.match(/^\/research\/jobs\/([^/]+)\/(approve|pause|resume|cancel)$/);
      if (jobAction) {
        const id = decodeURIComponent(jobAction[1]);
        try {
          const action = jobAction[2] === "approve"
            ? this.researchScheduler.approve(id, "authenticated_founder", "one_registered_r001_run")
            : this.researchScheduler[jobAction[2]](id);
          return json({ job: action }, 200, cors);
        }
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
