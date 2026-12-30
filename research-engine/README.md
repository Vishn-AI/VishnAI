# Vishn Research Engine

## Unattended operating cycle

The GitHub repository workflow schedules a bounded research-and-verification cycle every 15 minutes. Each run first executes the Python and operations test suites, then retrieves literature, proposes candidates, evaluates them against the registered benchmark, updates the research memory/frontier, and commits generated research artefacts when they change. GitHub Actions may delay scheduled jobs during platform load; this is not a hard real-time scheduler. Pushes made by the research bot run verification only; they do not start another evolution cycle, which prevents a self-triggering commit loop.

The separate deployed Cloudflare learning Worker has a five-minute Cron Trigger and a Durable Object for persistent learning and approved research-job state. The core research Worker runs its registered synthetic experiment cycle hourly. The learning Worker currently runs a native curriculum over a small, registered synthetic program DSL; external teacher autorun is disabled by default. The core Worker runs registered synthetic experiments and retrieves bibliographic metadata, not full papers. Neither schedule implies continuous foundation-model training, unbounded compute scaling, or general intelligence.

The cycle is deliberately evidence-gated. It may update research records and verified benchmark artefacts, but it does **not** rewrite production source code, deploy new software, change its own permissions, or silently promote a candidate. A benchmark improvement is a candidate result, not proof of a general intelligence improvement. Source-code changes still require review and CI.

The latest report records whether candidate synthesis used a configured model endpoint or the deterministic fallback, plus the number of verified improvements. Without `LLM_MODEL` and a usable `LLM_API_KEY` (or a local Ollama endpoint), the cycle uses the deterministic fallback; it can continue operating, but should not be described as open-ended self-improvement. The workflow needs GitHub Actions enabled and repository `contents: write` permission to persist generated artefacts.

## Local co-research

From the repository root:

```bash
python -m pip install -r research-engine/requirements.txt
python -m research_engine.cowork --goal "Investigate a new hypothesis in my target domain"
python research-engine/daemon.py
```

The daemon reads pending directives from `research-engine/DIRECTIVES.json`, optionally retrieves recent papers from the official arXiv Atom API, asks an OpenAI-compatible endpoint for a candidate when configured, validates candidate AST, runs bounded benchmark subprocesses, updates HDC memory and `research-engine/FRONTIER.md`, and records evaluated trajectories in `evolution_dataset.jsonl`.

### LLM endpoint configuration

Set `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`. The base URL may be an OpenAI-compatible API root or a full `/chat/completions` URL. Ollama can be used with its OpenAI-compatible endpoint. Without credentials, or with `VISHN_OFFLINE=1`, the engine uses a deterministic local candidate.

### Deep adapter training

Install the optional training stack with `python -m pip install -r research-engine/requirements-lora.txt`, then run:

```bash
python research-engine/evolver.py --help
```

The base model must be locally available unless `VISHN_LOCAL_MODEL_ONLY=0` is explicitly set. Only verified accepted trajectories are used. Adapter training is opt-in; scheduled CI does not download or train foundation models.

## Security and scientific scope

The AST validator rejects imports and reflective or file/process APIs; candidates execute in a resource-limited child process with a reduced environment. This is defence-in-depth, **not** a hardened security boundary against adversarial Python. Do not run candidates from untrusted parties on a machine holding secrets. Use a disposable container or VM for stronger isolation.

The included default benchmark currently evaluates exact integer sorting. Literature ingestion enriches the research context, but a paper abstract is not a proof and a benchmark win is not a scientific result. Add domain-specific datasets, formal properties, and independent replication before treating discoveries as validated research. HDC/Poincaré/MPS are research representations; no quantum speedup or superintelligence claim is made.

## Ops service

From `ops/`:

```bash
npm install
npm run build
npm test
ADMIN_TOKEN="$(openssl rand -hex 32)" WEBHOOK_SECRET="$(openssl rand -hex 32)" npm start
```

The service listens on `127.0.0.1:8787` by default. Set `HOST=0.0.0.0` only behind a private network or authenticated reverse proxy. Open `/dashboard`, enter the API bearer token, then review queued items. Set `DEFAULT_TENANT_ID` to enable the 15-minute scheduled polling loop. Set AWS credentials through the standard AWS SDK credential chain and optionally `AWS_REGION`. Set `STRIPE_SECRET_KEY` to enable read-only Stripe invoice ingestion. The scheduled loop stages idempotent AWS monthly cost snapshots and overdue Stripe invoice drafts for review.

Cloud cost and Stripe connectors are read-only. The approval console records approvals and rejections with an audit trail; this release deliberately does not terminate cloud resources or dispatch payment emails. Estimated savings are not verified cash savings. Only independently evidenced and contractually accepted amounts belong in the performance-fee ledger. The SQLite ledger is append-only for verified entries but remains local storage, not a distributed tamper-proof financial system.
