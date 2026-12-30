# Vishn Foundation — Operational Handoff

Updated: 2026-12-30

## Current state

- Core research Worker responds at `https://vishn-core-runtime.dhairytopia.workers.dev/health`.
- Learning Worker responds at `https://vishn-learning-runtime.dhairytopia.workers.dev/health`.
- Founder workspace: `https://vishn-learning-runtime.dhairytopia.workers.dev/operator`.
- The founder workspace requires the Worker admin token. The UI keeps the token in the tab's session storage and sends it only to this Worker. Do not commit it or paste it into public/shared places.
- The learning runtime is currently **degraded**. Its learning event chain verifies only through event 1418; event 1419 is the first broken event. Learning writes and capability updates are disabled by the runtime's read-only integrity guard.
- Genesis research integrity is valid, but the live research workspace currently has 1 objective, 1 hypothesis, 3 experiment registrations, 0 persisted results and 0 independently verified execution records.
- One old research job was repeatedly recovered without producing a run artifact (49 attempts in the last observed health response). Do not manually restart it until its failure is investigated.

## Changes merged

PR [#232](https://github.com/Vishn-AI/VishnAI/pull/232) was merged to `main` as `4f9117201eee25bffa9b2165791d9681671a1713`.

It caps automatic recovery of interrupted research jobs at three attempts by default. Once the cap is reached, the job is marked failed and requires fresh founder approval before another run. This prevents an unattended infinite retry loop.

Validation:
- PR CI: passed.
- Main deployment workflow source verification: `npm run check` and all 291 tests passed.
- Research/operations workflow: operations build and tests passed; research Python compilation, tests and CLI smoke test passed. The offline daemon step was still running at handoff time.

## Deployment blocker

The merged source has **not** been deployed to the learning Worker. GitHub Actions failed at the deploy step because repository secret `CLOUDFLARE_API_TOKEN` is absent.

To deploy:
1. Create a Cloudflare API token with Workers Scripts edit and Durable Objects deployment permissions.
2. In GitHub, open VishnAI → Settings → Secrets and variables → Actions.
3. Add repository secret named exactly `CLOUDFLARE_API_TOKEN`.
4. Open Actions → Deploy Vishn learning runtime → Run workflow on `main`, or push a matching change.
5. Confirm the workflow succeeds, then re-fetch the learning Worker health endpoint and verify the retry limit is active.

Never send the token in chat or commit it to the repository.

## Safe next actions

1. Deploy the bounded-retry repair.
2. Confirm the old 49-attempt job is marked failed rather than endlessly reapproved.
3. Preserve the full learning event journal. Do not truncate, rewrite or silently skip the damaged suffix. Take a backup, quarantine the invalid suffix with provenance, and implement a tested recovery checkpoint before restoring learning writes.
4. Run one bounded R001 experiment only after the old job and runtime state are understood. Verify its result independently and confirm it persists across a Worker restart before claiming a completed learning cycle.

## Capability boundary

Vishn currently has a persistent research scheduler, a bounded R001 benchmark path, a founder workspace, Genesis objective/hypothesis/experiment records, and a learning system designed to accept evaluated lessons. This is not yet a general-purpose autonomous researcher or a self-improving neural general intelligence. The registered benchmark is narrow; a verified metric recomputation is not evidence of superintelligence or broad capability growth.

The Cloudflare scheduled runtime can continue operating between conversations only when its deployed code, alarms, credentials and storage are healthy. ChatGPT does not run Vishn in the background.
