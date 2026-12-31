# Independent intelligence boundary

## Non-negotiable runtime rule

Vishn production inference is native. It must not call Claude, GPT, Gemini, an OpenAI-compatible endpoint, Ollama, or another model as a primary runtime or fallback. An unavailable native capability must return a bounded uncertainty or capability error; it must not silently route to another model.

## Optional Claude teacher

Claude may be used only as an explicitly enabled training teacher. Teacher output is untrusted proposal material, not truth. It must be parsed, attributed to its source, tested on disjoint held-out tasks, checked for regressions and retention, and independently evaluated before any candidate can be promoted. Claude is not present in the inference path.

Two separate environment switches are required:

- `VISHN_CLAUDE_TEACHER_ENABLED=true` permits the Claude teacher adapter to be constructed.
- `VISHN_TEACHER_AUTORUN=true` additionally permits scheduled teacher sessions.

Both default to disabled. No OpenAI-compatible teacher is loaded by the production learning worker.

## Current scope and limitations

The existing native learner improves policies in a bounded symbolic list-transformation DSL. Its self-generated curriculum is not broad scientific learning, open-ended language understanding, or evidence of general intelligence. The independent inference boundary does not eliminate hallucinations by itself. Each capability needs explicit evidence contracts, calibrated abstention, adversarial evaluation, provenance and independent verification.

## Evolution governance

Experimental candidates remain separate from the active policy until evaluation passes. Promotion must preserve lineage and a rollback path. Research findings are labelled supported, refuted or inconclusive; retrieval metadata alone is not scientific verification. No self-modification of constitutional constraints or runtime authority is permitted.
