import { createHash, randomUUID } from "node:crypto";

const GENESIS = "0".repeat(64);
const clone = value => structuredClone(value);
const canonical = value => {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  return JSON.stringify(value);
};
const digest = value => createHash("sha256").update(canonical(value)).digest("hex");
const text = (value, name, max = 2000) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(name + " must be a non-empty string of at most " + max + " characters.");
  return value.trim();
};
const id = (value, name = "id") => {
  const result = text(value, name, 100);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,99}$/.test(result)) throw new Error(name + " contains unsupported characters.");
  return result;
};
const refs = value => {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100) throw new Error("evidence_refs must contain 1..100 references.");
  return [...new Set(value.map((item, index) => text(item, "evidence_refs[" + index + "]", 500)))];
};

export class GenesisMemoryBackend {
  constructor() { this.events = []; }
  loadEvents() { return clone(this.events); }
  appendEvent(event) { this.events.push(clone(event)); }
}

export class GenesisDurableObjectSqlBackend {
  constructor(sql) {
    this.sql = sql;
    sql.exec("CREATE TABLE IF NOT EXISTS vishn_genesis_events (seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, type TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, data_json TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL UNIQUE)");
  }
  loadEvents() {
    return this.sql.exec("SELECT seq,id,type,at,actor,data_json,prev_hash,hash FROM vishn_genesis_events ORDER BY seq ASC").toArray()
      .map(row => ({ seq: row.seq, id: row.id, type: row.type, at: row.at, actor: row.actor, data: JSON.parse(row.data_json), prev_hash: row.prev_hash, hash: row.hash }));
  }
  appendEvent(event) {
    this.sql.exec("INSERT INTO vishn_genesis_events (seq,id,type,at,actor,data_json,prev_hash,hash) VALUES (?,?,?,?,?,?,?,?)",
      event.seq, event.id, event.type, event.at, event.actor, JSON.stringify(event.data), event.prev_hash, event.hash);
  }
}

const emptyState = () => ({ schema: "vishn.genesis/1", objectives: {}, hypotheses: {}, sources: {}, experiments: {}, results: {}, findings: {}, event_count: 0, head_hash: GENESIS });

function apply(state, event) {
  const { type, data } = event;
  if (type === "objective.created") state.objectives[data.id] = clone(data);
  else if (type === "hypothesis.registered") state.hypotheses[data.id] = clone(data);
  else if (type === "source.recorded") state.sources[data.id] = clone(data);
  else if (type === "experiment.registered") state.experiments[data.id] = clone(data);
  else if (type === "result.recorded") state.results[data.id] = clone(data);
  else if (type === "finding.recorded") state.findings[data.id] = clone(data);
  else throw new Error("Unknown Genesis event: " + type);
  state.event_count = event.seq;
  state.head_hash = event.hash;
}

export class GenesisWorkspace {
  constructor(backend = new GenesisMemoryBackend(), { clock = () => new Date(), actor = "researcher" } = {}) {
    if (!backend || typeof backend.loadEvents !== "function" || typeof backend.appendEvent !== "function") throw new Error("Genesis backend must implement loadEvents and appendEvent.");
    this.backend = backend;
    this.clock = clock;
    this.actor = text(actor, "actor", 100);
    this.state = emptyState();
    const events = backend.loadEvents();
    let previous = GENESIS;
    for (let index = 0; index < events.length; index++) {
      const event = events[index];
      const body = { seq: event.seq, id: event.id, type: event.type, at: event.at, actor: event.actor, data: event.data, prev_hash: event.prev_hash };
      if (event.seq !== index + 1 || event.prev_hash !== previous || digest(body) !== event.hash) throw new Error("Genesis event-chain integrity failure at sequence " + event.seq + ".");
      apply(this.state, event);
      previous = event.hash;
    }
  }

  now() { const value = this.clock(); return (value instanceof Date ? value : new Date(value)).toISOString(); }

  append(type, data) {
    const body = { seq: this.state.event_count + 1, id: randomUUID(), type, at: this.now(), actor: this.actor, data: clone(data), prev_hash: this.state.head_hash };
    const event = { ...body, hash: digest(body) };
    this.backend.appendEvent(event);
    apply(this.state, event);
    return clone(event);
  }

  createObjective(input = {}) {
    const objective = {
      id: id(input.id), title: text(input.title, "title", 180), question: text(input.question, "question", 2000),
      scope: text(input.scope, "scope", 2000),
      success_criteria: Array.isArray(input.success_criteria) && input.success_criteria.length
        ? input.success_criteria.map((item, i) => text(item, "success_criteria[" + i + "]", 500)) : (() => { throw new Error("success_criteria must be a non-empty array."); })(),
      status: "open", created_at: this.now()
    };
    if (this.state.objectives[objective.id]) throw new Error("Objective already exists: " + objective.id);
    this.append("objective.created", objective);
    return clone(objective);
  }

  registerHypothesis(input = {}) {
    const objectiveId = id(input.objective_id, "objective_id");
    if (!this.state.objectives[objectiveId]) throw new Error("Unknown objective: " + objectiveId);
    const hypothesis = {
      id: id(input.id), objective_id: objectiveId, statement: text(input.statement, "statement", 2000),
      null_hypothesis: text(input.null_hypothesis, "null_hypothesis", 2000),
      falsifier: text(input.falsifier, "falsifier", 2000), metric: text(input.metric, "metric", 300),
      rationale: text(input.rationale, "rationale", 2000), preregistered: true, registered_at: this.now()
    };
    if (this.state.hypotheses[hypothesis.id]) throw new Error("Hypothesis already exists: " + hypothesis.id);
    this.append("hypothesis.registered", hypothesis);
    return clone(hypothesis);
  }

  recordSource(input = {}) {
    const source = {
      id: id(input.id), title: text(input.title, "title", 500), url: text(input.url, "url", 2000),
      source_type: text(input.source_type, "source_type", 80),
      accessed_at: input.accessed_at ? text(input.accessed_at, "accessed_at", 80) : this.now(),
      notes: String(input.notes || "").slice(0, 4000), content_sha256: input.content_sha256 ? text(input.content_sha256, "content_sha256", 64) : null
    };
    if (this.state.sources[source.id]) throw new Error("Source already exists: " + source.id);
    this.append("source.recorded", source);
    return clone(source);
  }

  registerExperiment(input = {}) {
    const hypothesisId = id(input.hypothesis_id, "hypothesis_id");
    if (!this.state.hypotheses[hypothesisId]) throw new Error("Unknown hypothesis: " + hypothesisId);
    const experiment = {
      id: id(input.id), hypothesis_id: hypothesisId, protocol: text(input.protocol, "protocol", 10000),
      baseline: text(input.baseline, "baseline", 1000), metrics: Array.isArray(input.metrics) && input.metrics.length ? input.metrics.map((v, i) => text(v, "metrics[" + i + "]", 200)) : (() => { throw new Error("metrics must be a non-empty array."); })(),
      seed_schedule: Array.isArray(input.seed_schedule) ? input.seed_schedule.slice(0, 1000).map(Number) : [],
      implementation_ref: input.implementation_ref ? text(input.implementation_ref, "implementation_ref", 500) : null,
      registered_at: this.now(), status: "registered"
    };
    if (experiment.seed_schedule.some(seed => !Number.isSafeInteger(seed) || seed < 0)) throw new Error("seed_schedule must contain non-negative safe integers.");
    if (this.state.experiments[experiment.id]) throw new Error("Experiment already exists: " + experiment.id);
    this.append("experiment.registered", experiment);
    return clone(experiment);
  }

  recordResult(input = {}) {
    const experimentId = id(input.experiment_id, "experiment_id");
    if (!this.state.experiments[experimentId]) throw new Error("Unknown experiment: " + experimentId);
    const result = {
      id: id(input.id), experiment_id: experimentId, run_id: id(input.run_id, "run_id"),
      status: ["completed", "failed", "inconclusive"].includes(input.status) ? input.status : (() => { throw new Error("status must be completed, failed or inconclusive."); })(),
      metrics: input.metrics && typeof input.metrics === "object" && !Array.isArray(input.metrics) ? clone(input.metrics) : (() => { throw new Error("metrics must be an object."); })(),
      evidence_refs: refs(input.evidence_refs), evaluator: text(input.evaluator, "evaluator", 300),
      limitations: Array.isArray(input.limitations) ? input.limitations.map((v, i) => text(v, "limitations[" + i + "]", 1000)) : [],
      verified: input.verified === true, recorded_at: this.now()
    };
    if (this.state.results[result.id]) throw new Error("Result already exists: " + result.id);
    this.append("result.recorded", result);
    return clone(result);
  }

  recordFinding(input = {}) {
    const hypothesisId = id(input.hypothesis_id, "hypothesis_id");
    if (!this.state.hypotheses[hypothesisId]) throw new Error("Unknown hypothesis: " + hypothesisId);
    const status = ["supported", "refuted", "inconclusive"].includes(input.status) ? input.status : (() => { throw new Error("Finding status must be supported, refuted or inconclusive."); })();
    const evidenceRefs = refs(input.evidence_refs);
    const linkedResults = evidenceRefs.map(ref => this.state.results[ref]).filter(Boolean);
    if (!linkedResults.length) throw new Error("A finding must cite at least one recorded experiment result by result ID.");
    if (status === "supported" && !linkedResults.some(result => result.verified && result.status === "completed")) throw new Error("A supported finding requires a verified completed result.");
    const finding = {
      id: id(input.id), hypothesis_id: hypothesisId, status, statement: text(input.statement, "statement", 2000),
      evidence_refs: evidenceRefs, limitations: Array.isArray(input.limitations) ? input.limitations.map((v, i) => text(v, "limitations[" + i + "]", 1000)) : [],
      recorded_at: this.now()
    };
    if (this.state.findings[finding.id]) throw new Error("Finding already exists: " + finding.id);
    this.append("finding.recorded", finding);
    return clone(finding);
  }

  snapshot() { return clone(this.state); }

  verifyChain() {
    const events = this.backend.loadEvents();
    let previous = GENESIS;
    for (let index = 0; index < events.length; index++) {
      const event = events[index];
      const body = { seq: event.seq, id: event.id, type: event.type, at: event.at, actor: event.actor, data: event.data, prev_hash: event.prev_hash };
      if (event.seq !== index + 1 || event.prev_hash !== previous || digest(body) !== event.hash) return { ok: false, broken_at_seq: event.seq, verified_events: index };
      previous = event.hash;
    }
    return { ok: true, verified_events: events.length, head_hash: previous };
  }
}
