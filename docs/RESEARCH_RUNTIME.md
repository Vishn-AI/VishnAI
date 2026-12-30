# Persistent research runtime

The learning Durable Object now hosts a separate, approval-gated research-job scheduler. It reuses the existing SQLite Durable Object, Genesis hash-chained research workspace, and the registered VISHN-R001 benchmark. It does not create a second model runtime.

## Job lifecycle

`awaiting_approval -> approved -> running -> completed`

Queued jobs may be paused, resumed or cancelled. A failed run is preserved and does not automatically retry. Each job carries its question, scope, validated benchmark configuration, run budget, attempt count, timestamps and next action. The scheduler claims one approved job per scheduled tick.

The Durable Object stores jobs and run artifacts in `vishn_research_jobs` and `vishn_research_runs`. A restart recovery pass checks interrupted jobs before claiming new work. If the current attempt's result was committed, recovery completes the job from that record; otherwise it returns the job to the approved queue. A prior run from an earlier repeat does not satisfy the current attempt.

## Registered experiment boundary

The first registered runner is `runVishnR001`. Its inputs are bounded (at most ten integer seeds, 20–2,000 scenarios per seed, and a maximum time horizon of 6–30). It runs trusted repository code. The scheduler does **not** execute generated or user-supplied source code. Arbitrary candidate execution still requires a separately provisioned isolated execution service and is not enabled.

Each run stores the exact configuration, configuration SHA-256, full result, result-metrics SHA-256, status and timestamp. A replay endpoint reruns the recorded configuration and compares metric hashes. This is deterministic reproducibility for the registered synthetic benchmark, not an independent scientific replication.

Successful R001 runs are also linked into Genesis as an objective, preregistered hypothesis, experiment protocol, result and explicitly inconclusive finding. The result's evidence reference is the stored metrics hash. No automatic superiority claim or production promotion is made.

## Authenticated API

All endpoints below require the configured `VISHN_LEARNING_ADMIN_TOKEN` bearer token.

| Method | Path | Purpose |
|---|---|---|
| GET | `/research` | Genesis snapshot, integrity status and job list |
| GET | `/research/jobs` | List research jobs |
| POST | `/research/jobs` | Create a job in `awaiting_approval` |
| POST | `/research/jobs/:id/approve` | Approve bounded execution |
| POST | `/research/jobs/:id/pause` | Pause a queued job |
| POST | `/research/jobs/:id/resume` | Resume a paused job |
| POST | `/research/jobs/:id/cancel` | Cancel a non-terminal job |
| GET | `/research/jobs/:id/runs` | Inspect persisted runs |
| POST | `/research/runs/:id/reproduce` | Re-execute recorded configuration and compare hashes |
| POST | `/tick` | Run one learning tick and one eligible research job |

Create a job with JSON such as:

```json
{
  "question": "Does evidence-obligation verification reduce incorrect closure?",
  "scope": "VISHN-R001 synthetic benchmark only; no production data.",
  "config": { "seeds": [11, 29, 47], "scenariosPerSeed": 300, "maxTime": 8 },
  "budget_runs": 1
}
```

Creation does not grant execution authority. The founder must call the approval endpoint. The learning Worker has a Cloudflare Cron Trigger every five minutes and executes at most one approved research job per tick. A separate core research Worker runs its registered synthetic experiment cycle hourly. These are two distinct schedules and workloads.

## Known limits

- No literature search or citation verification is connected to this scheduler.
- The registered R001 benchmark is synthetic and hand-specified.
- The deterministic model-based baseline is not a trained predictive model.
- No generated-code sandbox exists; only registered trusted benchmark code is executable.
- No general-purpose foundation model is trained by this scheduler.
- The API is authenticated, but a polished Genesis browser interface is not implemented in this repository.
- The learning worker's external teacher calls remain disabled unless credentials, model identifiers and cost limits are configured.
- Worker deployment and live credential configuration must be verified in the target Cloudflare account; a GitHub commit alone does not deploy it.
