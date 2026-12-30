# VishnAI — Independent Artificial Intelligence

This repository contains **VishnAI**, an independent AI research and engineering system. Its purpose is to develop and evaluate its own reasoning, memory, learning, verification and orchestration capabilities as a standalone intelligence system. It is not the private superintelligence research environment.

**VishnSI** is a separate, private repository for the long-horizon superintelligence research programme, persistent research agenda, autonomous work coordination and governed capability evolution. VishnAI may contribute independently developed components to VishnSI only through an explicit, reviewed interface; private VishnSI state, credentials and founder workspace do not belong here.

This repository is not the public website, a customer interface, a marketing repository or a prompt collection.

## System responsibilities

- **Operational reality:** represent organisations, events, commitments, transactions, evidence, provenance, uncertainty and time.
- **Cybernetic control:** observe state, compare it with objectives and constraints, select bounded interventions, measure outcomes and revise internal state.
- **Intelligence:** model-free reasoning over structured business state, provenance-bearing evidence, constrained optimisation, registered specialists, explicit authority and independent verification. No chatbot or hosted language model is part of the runtime.
- **Dialogue:** `engine/dialogue.js` answers a bounded set of operational questions from persisted workspace records, attaches evidence references and explicitly declines unsupported general-knowledge questions. It is a native deterministic dialogue kernel, not a trained general-purpose language model.
- **Specialist agents:** execute narrow, testable workstreams with explicit inputs, outputs, budgets and failure states.
- **Orchestration:** decompose objectives, assign work, coordinate parallel results, resolve evidence and supervise task lifecycle.
- **Memory:** preserve sourced facts, assumptions, forecasts and recommendations with revision history.
- **Authority:** classify actions, enforce permissions, approval gates, budgets and kill switches.
- **Verification:** independently check source references and postconditions before accepting results.
- **Evaluation:** compare against deterministic baselines, inject failures and measure accuracy, calibration, latency and resource use.
- **Self-model:** `buildSelfModel()` reports declared capabilities, observed component health, unknowns and blockers. It is operational introspection, not consciousness; missing observations remain unknown.
- **Guarded adaptation:** `proposeSafeAdaptation()` forms a bounded candidate from verified, directly attributable outcomes and evaluates it on a separate holdout set. It never mutates the live policy; promotion requires separate authorised review.

## Architecture

`engine/` contains the domain and intelligence implementation.

`core/` exposes the stable programmatic entry point.

`functions/`, `workers/` and `supabase/` contain runtime and persistence adapters. They must not own domain truth; they call the core under authenticated tenant scope.

`schema/` contains versioned data contracts. `tests/` contains unit, integration and regression tests. `docs/` records implementation contracts and research-informed design constraints.

## Start

Requires Node.js 20 or later.

```bash
npm install
npm run check
npm test
```

Run the deterministic multi-specialist orchestration experiment:

```js
import { runIndependentOrchestration, evaluateOperationalControls, buildSelfModel, proposeSafeAdaptation } from "./core/index.js";

const result = await runIndependentOrchestration({
  workspaceId: "example-workspace",
  objective: "Review revenue and delivery operations",
  leads: [], invoices: [], payments: [], contracts: [], commitments: []
});

const control = evaluateOperationalControls({
  metrics: [{ id: "overdue_receivables", target: 100, observed: 62, direction: "at_least",
    impact: 2, confidence: 0.9, effort: 1, gain: 0.35, max_step: 20 }]
});

const self = buildSelfModel({ observations: [] });
const adaptation = proposeSafeAdaptation({
  current_policy: { version: "1", priority_threshold: 0.5 },
  outcome_history: [],
  holdout_history: []
});

console.log(result.status, control.proposals, self.blockers, adaptation.status);
```

## Decision validity at execution time

`engine/decision-validity-envelope.js` implements a fail-closed Decision Validity Envelope (DVE). It binds an operation to its evidence versions and freshness bounds, authority principal/scopes/epoch, policy version, resource scope, preconditions, fencing token, idempotency key and independent verification plan. Immediately before execution, the micro-operation runtime revalidates those assumptions. Missing observations, stale evidence, revoked or changed authority, policy drift, scope changes, changed preconditions, stale fencing tokens and consumed idempotency keys reject the operation.

External micro-operations now require a DVE as well as the existing action-specific constitutional grant and per-operation approval. The envelope is not a signature or a substitute for authenticated server-side state: callers must build it inside a trusted boundary and supply current state from authoritative systems. This reference implementation is covered by regression tests; it has not yet been integrated into the production Pages approval endpoints or deployed external connector execution, which remain disabled.

## Cybernetic operational control

`engine/operational-control.js` evaluates measured business-state deviations against target states and tolerances. It applies bounded proportional corrections and ranks deviations using an explicit attention score:

`priority = 100 × impact × confidence × normalized_deviation ÷ effort`

The output is a proposal, not an executed intervention. Inputs must be measured and appropriately normalised by the caller; the score is an explainable ranking heuristic, not a probability or causal estimate. Every proposal remains subject to human approval.

## Evidence discipline

A deterministic result is not proof of general intelligence. A specialist is not autonomous merely because it has an agent name. A proposal is not an executed action. A generated asset is not verified business impact.

The independent orchestrator currently runs four deterministic specialists in parallel, resolves their evidence references through a supervisor and returns internal recommendations. It does not call a language model, mutate records or perform external actions. The operational control kernel proposes bounded corrections from supplied metrics; it does not connect to live business systems or execute those corrections.

The model-backed conversational, sales and planning endpoints are disabled. A native model-free dialogue kernel is available through `respondToUser()`; it can answer supported questions about workspace responsibilities and receivables assessments using supplied records, with evidence references and explicit limits. It does not provide unrestricted general conversation or external-world knowledge. The shared operating cycle is implemented in `engine/intelligence-cycle.js`. The new self-model and adaptation primitives are not yet wired to live telemetry or a production policy lifecycle. They are testable core functions, not evidence of continuous self-evolution.

## Repository separation

- [VishnAI](https://github.com/Vishn-AI/VishnAI): independent AI system and its standalone research/engineering core.
- [VishnSI](https://github.com/Vishn-AI/VishnSI): private superintelligence research foundation. Do not place private state, credentials or founder workspace data in this public repository.
- [Research](https://github.com/Vishn-AI/research): approved public hypotheses, methods, experiments and results.
- [Website](https://github.com/Vishn-AI/website): public identity and product website.


## Evidence-gated policy evolution

`engine/operational-evolution.js` searches a bounded neighbourhood of operational policy thresholds using directly attributable, independently verified outcomes. It checks training/holdout evidence-reference separation, applies a false-positive ceiling, records the evaluator version and returns candidate policies for review. It does not mutate the live policy, train a foundation model, rewrite source code or establish continuous self-evolution. See `docs/research/evidence-gated-operational-evolution.md` for the hypothesis, prior work, limitations and required experiment.


## Isolated learning laboratory

The one-to-one teacher-learning system lives under `engine/learning/`. It is deliberately separated from production inference:

- `TrainingEngine` runs an eight-stage cycle: assess, teach, question, implement, test, evaluate, consolidate and reassess.
- External teacher adapters are used only to propose lessons and critiques. Vishn compiles candidate skill policies and evaluates them with its own deterministic interpreter, held-out tasks, cross-domain regression checks and delayed-retention tests.
- Accepted changes are versioned laboratory skill policies with parent hashes and rollback lineage. They do not silently change the production runtime or the constitutions.
- `LearningStore` is an event-sourced store with a SHA-256 hash chain. It supports local file storage, in-memory tests and Cloudflare Durable Object SQLite storage.
- Teacher credentials and explicit token prices are required before any paid call. The engine enforces daily, per-session and per-call limits. Provider outputs are untrusted training inputs, not authority.

### Persistent scheduled runtime

A separately deployable Cloudflare Worker and SQLite Durable Object are defined in `workers/vishn-learning-runtime.js` and `wrangler.learning.toml`. The runtime exposes authenticated status, session inspection, capability history, manual lesson intake, pause/resume and tick endpoints. A Durable Object alarm reschedules the next bounded learning cycle five minutes after the previous cycle completes. A separate offset Cron watchdog runs at minutes 2, 17, 32 and 47; a persistent tick lease serializes the two entry points. This keeps the learning loop active between Worker requests and recovers if a scheduled invocation is delayed.

Deploy separately from the public website:

```bash
npx wrangler deploy --config wrangler.learning.toml
npx wrangler secret put VISHN_LEARNING_ADMIN_TOKEN --config wrangler.learning.toml
```

Configure external teacher secrets only if paid teacher calls are intended:

- `ANTHROPIC_API_KEY`, `VISHN_TEACHER_A_MODEL`, `VISHN_TEACHER_A_INPUT_USD_PER_MTOK`, `VISHN_TEACHER_A_OUTPUT_USD_PER_MTOK`
- `OPENAI_API_KEY`, `VISHN_TEACHER_B_MODEL`, `VISHN_TEACHER_B_INPUT_USD_PER_MTOK`, `VISHN_TEACHER_B_OUTPUT_USD_PER_MTOK`

The Worker is deployed at `https://vishn-learning-runtime.dhairytopia.workers.dev`. Its public `/health` endpoint has been checked successfully; administrative endpoints require the Cloudflare secret `VISHN_LEARNING_ADMIN_TOKEN`. The alarm runs every five minutes; the offset Cron watchdog runs every fifteen minutes. A persistent Durable Object storage lease prevents overlapping ticks. The deployed default keeps `VISHN_TEACHER_AUTORUN=false`; set it to `true` only after credentials, model names and price tables are configured and the budget is accepted. The default budget ceiling is USD 0.05 per day, USD 0.05 per session and two calls per day. No Anthropic or OpenAI teacher credentials are currently configured, so external teacher calls are not running. The worker does not create credentials, pay for APIs, or deploy itself.

Admin endpoints (Bearer token required): `/status`, `/sessions`, `/sessions/:id`, `/capabilities`, `POST /tick`, `POST /lesson`, `POST /pause`, and `POST /resume`. `GET /health` is a minimal public health check.

### Current learning boundary

This is a real, bounded skill-learning laboratory—not a trained foundation model, not general intelligence, and not evidence of parity with Claude or GPT. Its current executable learning domain is a small symbolic list-transformation DSL. The external teacher adapters can be configured, but the scheduled worker is not deployed by a repository commit. A Cloudflare deployment, admin secret and (for external teaching) provider credentials are still required. Production business operations remain a separate system and must not depend on unverified laboratory skill changes.


## Private Genesis research workspace

`engine/genesis-workspace.js` provides a persistent, hash-chained research record for objectives, preregistered hypotheses, source metadata, experiment protocols, results and findings. The authenticated learning Durable Object exposes it alongside the bounded teacher-learning laboratory. See [docs/GENESIS-001.md](docs/GENESIS-001.md) for the API and evidence contract.

The same runtime now exposes:
- `POST /teach` for an explicitly requested teacher-assisted learning session (credentials, model and price configuration required).
- `POST /assessment` for native teacher-free capability assessment.
- `GET /research` and authenticated research-record creation endpoints.

This makes the four initial foundations more directly usable: persistent research records, teacher acquisition, teacher-free assessment and experiment/evidence capture. It does not make the system a general intelligence. The current learned skill representation remains a bounded symbolic DSL, and the research API has no polished browser interface yet.

## EXP-007 — Provenance- and time-constrained memory retrieval

The hourly research runtime now executes five registered synthetic experiments. This includes [COMP-001](docs/research/COMP-001-compositional-program-induction.md), a held-out symbolic composition benchmark, and [EXP-007](docs/EXP-007-provenance-temporal-memory-retrieval.md), a provenance- and time-constrained memory retrieval benchmark. It compares recency-only retrieval with a guarded procedure that filters by validity interval, access scope, verification state and source provenance. It is a synthetic contract benchmark, not a deployed memory service or a general semantic-retrieval result. The experiment does not mutate production code, memory or policy.


## Founder-to-experiment execution pathway

The private Founder Workspace exposes one end-to-end, approval-aware research pathway:

1. A founder enters `research R001: <context>` in the persistent conversation.
2. `engine/founder-research.js` registers a Genesis objective, falsifiable hypothesis and experiment protocol, then creates a persistent scheduler job.
3. The job remains `awaiting_approval` until the founder approves it in the private console. The one-time bootstrap job is authorised by the founder's explicit first-execution request.
4. The scheduler executes only the registered `VISHN-R001` pure-function benchmark. A two-minute durable execution lease prevents overlapping Cron/alarm invocations from reclaiming an active run; only stale jobs are recovered. It accepts no arbitrary source, filesystem access, network access or external side effects. The run is bounded to at most 5,000 synthetic scenarios.
5. `independent-evaluator.js` separately regenerates the registered scenarios and recomputes all aggregate metrics and confidence intervals. A mismatch is preserved as inconclusive; it cannot become a verified result.
6. The complete result, evaluator checks, execution profile, configuration and hashes are stored in the Durable Object-backed research run record. Genesis stores the linked result and an inconclusive scientific finding unless later evidence supports a stronger claim.
7. After a verified execution, the runtime queues a disjoint-seed replication. The founder-authorised replication chain is limited to three executions in any rolling 24-hour period. The first five-scenario smoke pilot validates the execution path only; its results are not statistically powered and cannot support a superiority claim. The scheduler pauses automatically when that budget is exhausted.

The benchmark runs as a registered, side-effect-free function in the existing Worker execution environment. This is capability isolation, not a separate OS process or a general-purpose code sandbox. The system does not run model-generated code, rewrite source, train foundation-model weights or deploy experimental code. A verified benchmark execution is not proof of a scientific hypothesis or superintelligence.

### Windows founder application

The existing private PWA is served by the same learning Worker at `/operator`. The `windows/` package installs it as an Edge application window with Desktop and Start Menu shortcuts. It uses the same remote runtime and persistent state; live operation requires internet access and the existing founder admin token. It is not a standalone executable or offline reasoning engine.
