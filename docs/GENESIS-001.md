# GENESIS-001 — Private Research Workspace Contract

**Status:** Implemented in core; deployment and live acceptance checks remain environment-dependent.

## Purpose

The Genesis workspace gives the researcher a persistent, inspectable record of objectives, preregistered hypotheses, sources, experiments, results and findings. It is separate from the commercial business-operations product and from the public research repository.

## Runtime

The authenticated learning Durable Object hosts a second SQLite event stream:

- `vishn_learning_events` — learning sessions, skill policies, budgets and capability assessments.
- `vishn_genesis_events` — research objectives, hypotheses, sources, experiment protocols, results and findings.

Both are append-only at the application layer and independently hash-chained. Genesis replays its journal at startup and rejects sequence, predecessor-hash or event-hash mismatches.

## Authenticated API

All endpoints below require `Authorization: Bearer <VISHN_LEARNING_ADMIN_TOKEN>`.

| Method | Route | Behaviour |
|---|---|---|
| GET | `/research` | Return research workspace snapshot and chain-integrity report |
| POST | `/research/objectives` | Create objective with question, scope and success criteria |
| POST | `/research/hypotheses` | Preregister hypothesis, null, metric and falsifier |
| POST | `/research/sources` | Record source metadata and optional content hash |
| POST | `/research/experiments` | Register protocol, baseline, metrics and seed schedule |
| POST | `/research/results` | Record a completed, failed or inconclusive result |
| POST | `/research/findings` | Record supported, refuted or inconclusive finding |
| POST | `/teach` | Start a bounded teacher-assisted learning session |
| POST | `/assessment` | Run and record native teacher-free capability assessment |

Requests are JSON and limited to 100 KB by the runtime. Errors return a non-success HTTP status and a bounded message.

## Evidence rules

- Hypotheses must reference an existing objective.
- Experiments must reference a registered hypothesis.
- Results must reference a registered experiment and include metrics, evidence references and evaluator identity.
- Findings must reference at least one recorded result.
- A finding cannot be marked supported unless at least one referenced result is both completed and explicitly verified.
- A finding's status is a recorded assessment, not a claim that the evaluator is infallible.
- The event journal is integrity-protected against undetected edits, not cryptographically authenticated against a compromised runtime or administrator.

## Learning integration

The existing `TrainingEngine` remains the bounded teacher-acquisition implementation. `POST /teach` allows an authenticated researcher to request a session from a configured teacher. The default teacher profile requires an API key, model identifier and explicit input/output token prices. The existing constitutional budget gate applies.

`POST /assessment` calls `runNativeCapabilityAssessment` without invoking a teacher. Its outputs are limited to the registered synthetic symbolic domains and must not be described as open-ended intelligence benchmarks.

Teacher-generated lessons remain untrusted proposals. The learner compiles candidates and evaluates them using its own registered interpreter, held-out tasks, cross-domain regression checks and delayed-retention procedures. No teacher is called from the production inference path.

## Operational requirements

The Worker must be deployed with the existing `wrangler.learning.toml` configuration. The operator must set `VISHN_LEARNING_ADMIN_TOKEN`. External teacher calls additionally require the corresponding provider credentials, model and price variables. External auto-training remains opt-in.

## Known limitations

- The current trainable representation is a symbolic list-transformation DSL, not a general neural foundation model.
- A successful skill update is not proof of broad transfer or intelligence.
- The research workspace records protocols and evidence; it does not itself discover scientific truths.
- The API is authenticated but does not yet provide a polished browser-based researcher UI.
- No source-code self-modification, automatic policy promotion to production, permission escalation or autonomous deployment is enabled.
