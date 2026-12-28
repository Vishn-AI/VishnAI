import { respondToUser } from "./dialogue.js";
const clone = value => structuredClone(value);
const MAX_TURNS = 400;
const MAX_MESSAGE = 4000;

export class FounderConversationSqlBackend {
  constructor(sql) {
    this.sql = sql;
    sql.exec("CREATE TABLE IF NOT EXISTS vishn_founder_conversation (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, role TEXT NOT NULL CHECK(role IN ('user','assistant')), content TEXT NOT NULL, created_at TEXT NOT NULL, evidence_json TEXT NOT NULL)");
  }
  append(turn) {
    this.sql.exec(
      "INSERT INTO vishn_founder_conversation (id,role,content,created_at,evidence_json) VALUES (?,?,?,?,?)",
      turn.id, turn.role, turn.content, turn.created_at, JSON.stringify(turn.evidence || [])
    );
    this.sql.exec("DELETE FROM vishn_founder_conversation WHERE seq NOT IN (SELECT seq FROM vishn_founder_conversation ORDER BY seq DESC LIMIT ?)", MAX_TURNS);
    return clone(turn);
  }
  list(limit = 100) {
    const bounded = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 100)));
    return this.sql.exec(
      "SELECT id,role,content,created_at,evidence_json FROM vishn_founder_conversation ORDER BY seq DESC LIMIT ?",
      bounded
    ).toArray().reverse().map(row => ({
      id: row.id, role: row.role, content: row.content, created_at: row.created_at,
      evidence: JSON.parse(row.evidence_json)
    }));
  }
  clear() { this.sql.exec("DELETE FROM vishn_founder_conversation"); }
}

const record = (id, type, summary) => ({ id, type, summary });
const date = value => value ? new Date(value).toISOString() : "time unavailable";

export function answerFounderMessage(message, { research, jobs, learningStatus, capabilities, coreResearch, previousTurns } = {}) {
  if (typeof message !== "string" || !message.trim() || message.length > MAX_MESSAGE) {
    throw new Error("Message must contain 1–4,000 characters.");
  }
  const q = message.toLowerCase();
  const objectives = Object.values(research?.objectives || {});
  const hypotheses = Object.values(research?.hypotheses || {});
  const experiments = Object.values(research?.experiments || {});
  const results = Object.values(research?.results || {});
  const findings = Object.values(research?.findings || {});
  const jobRows = Array.isArray(jobs) ? jobs : [];
  const evidence = [];
  const lines = [];
  const previousAssistant = [...(Array.isArray(previousTurns) ? previousTurns : [])].reverse().find(turn => turn.role === "assistant");
  const isFollowUp = /^(why|explain that|continue|elaborate|what do you mean|tell me more|expand on that)[?!., ]*$/i.test(message.trim());

  if (isFollowUp && previousAssistant) {
    lines.push("Conversation context — your follow-up refers to the previous answer:");
    lines.push(previousAssistant.content.slice(0, 2400));
    lines.push("That answer was grounded in the records available at the time. Its evidence references are retained below; no additional fact is inferred.");
    for (const item of previousAssistant.evidence || []) evidence.push(record(item.id, item.type, item.summary));
  } else if (/(what are we researching|researching now|active research|research status)/.test(q)) {
    lines.push("Research state from the persistent Genesis workspace:");
    if (!objectives.length) lines.push("No Genesis research objectives are recorded.");
    for (const item of objectives.slice(-12)) {
      lines.push("- " + item.title + " — " + item.status + ". Question: " + item.question);
      evidence.push(record(item.id, "genesis_objective", item.title));
    }
    lines.push("Registered hypotheses: " + hypotheses.length + "; experiments: " + experiments.length + "; results: " + results.length + "; findings: " + findings.length + ".");
    if (coreResearch) {
      lines.push("Persistent core research runtime: " + coreResearch.cycles_completed + " cycles; " + coreResearch.experiments_executed + " experiment records; " + coreResearch.verified_experiments + " locally verified experiment runs; latest cycle " + date(coreResearch.last_cycle_at) + ".");
      lines.push("Literature retrieval: " + (coreResearch.literature_research?.sources_retrieved ?? "unknown") + " bibliographic records retrieved. These are metadata leads, not reviewed full-text evidence.");
      lines.push("Research boundary: " + coreResearch.capability_boundary);
      evidence.push(record("vishn-core-status", "runtime_status", "Persistent core research runtime status"));
    } else {
      lines.push("Core research runtime status could not be retrieved in this request.");
    }
  } else if (/(what did you accomplish|what have you done|accomplishments|completed work|what happened while|while i was away)/.test(q)) {
    lines.push("Recorded activity (not inferred):");
    if (!jobRows.length && !results.length && !findings.length) lines.push("No completed research runs or findings are recorded.");
    for (const job of jobRows.slice(0, 10)) {
      lines.push("- Research job " + job.id + ": " + job.status + "; attempts " + job.attempts + "; runs " + job.runs_used + "/" + job.budget_runs + "; updated " + date(job.updated_at) + ".");
      evidence.push(record(job.id, "research_job", job.status));
    }
    for (const result of results.slice(-8)) {
      lines.push("- Result " + result.id + ": " + result.status + "; verified=" + result.verified + "; recorded " + date(result.recorded_at) + ".");
      evidence.push(record(result.id, "experiment_result", result.status));
    }
    for (const finding of findings.slice(-8)) {
      lines.push("- Finding " + finding.id + ": " + finding.status + " — " + finding.statement);
      evidence.push(record(finding.id, "research_finding", finding.status));
    }
    if (coreResearch) {
      lines.push("Core research runtime: " + coreResearch.cycles_completed + " cycles, " + coreResearch.experiments_executed + " registered experiment executions, " + coreResearch.verified_experiments + " locally verified runs. Last cycle: " + date(coreResearch.last_cycle_at) + ".");
      lines.push("Latest literature retrieval status: " + (coreResearch.literature_research?.last_status || "not reported") + "; records retrieved: " + (coreResearch.literature_research?.sources_retrieved ?? "unknown") + ". Metadata is not equivalent to paper review.");
      evidence.push(record("vishn-core-status", "runtime_status", "Persistent core research runtime status"));
    }
  } else if (/(why.*(fail|failed)|failed.*experiment|experiment.*fail)/.test(q)) {
    const failed = jobRows.filter(job => job.status === "failed");
    if (!failed.length) lines.push("No failed research jobs are present in the current scheduler records. That does not establish that every experiment succeeded.");
    for (const job of failed) {
      lines.push("- " + job.id + ": " + (job.last_error || "No error detail recorded.") + " Next action: " + job.next_action);
      evidence.push(record(job.id, "failed_research_job", job.last_error || job.status));
    }
  } else if (/(what should.*(next|investigate)|next research|recommend.*research)/.test(q)) {
    const open = objectives.filter(item => item.status === "open");
    const unresolvedJobs = jobRows.filter(job => ["awaiting_approval", "approved", "paused", "failed"].includes(job.status));
    lines.push("Evidence-based next-step candidates:");
    if (unresolvedJobs.length) {
      for (const job of unresolvedJobs.slice(0, 8)) {
        lines.push("- Review job " + job.id + " (" + job.status + "): " + job.next_action);
        evidence.push(record(job.id, "research_job", job.status));
      }
    } else if (open.length) {
      for (const item of open.slice(0, 8)) {
        lines.push("- Review objective " + item.id + ": " + item.title + ". No next action is inferred from missing experiment evidence.");
        evidence.push(record(item.id, "genesis_objective", item.title));
      }
    } else {
      lines.push("There is no open objective or unresolved job in the current records. Register a falsifiable research question before starting another run.");
    }
  } else if (/(capabilit|learning|training|teacher|claude|distill|evolv|self.train)/.test(q)) {
    lines.push("Learning runtime state:");
    lines.push("Scheduler: " + (learningStatus?.scheduler?.paused ? "paused" : "not reported as paused") + "; ticks run: " + (learningStatus?.scheduler?.ticks_run ?? "unknown") + ".");
    lines.push("Recorded capability assessments: " + (capabilities?.assessments?.length ?? "unknown") + ".");
    const teachers = learningStatus?.teachers || [];
    lines.push("Teacher pool:");
    if (!teachers.length) lines.push("- No teacher descriptors were returned.");
    for (const teacher of teachers) {
      const state = teacher.available_for_training ? "available" : "blocked";
      const blockers = (teacher.blockers || []).map(item => item.message || item.code).join("; ");
      lines.push("- " + teacher.label + " (" + teacher.kind + "): " + state + (blockers ? ". Blockers: " + blockers : "."));
      evidence.push(record(teacher.id, "teacher_provider_status", state));
    }
    lines.push("This is a bounded skill-learning laboratory. Teacher outputs are untrusted candidate lessons; accepted skill changes require evaluation and remain separate from production inference. This runtime does not train or become a general-purpose foundation model, and no claim of mastering arbitrary subjects is justified.");
  } else {
    const native = respondToUser({ message, context: { responsibilities: [], receivablesAssessments: [] } });
    lines.push(native.answer);
    if (native.suggested_next_step) lines.push("Suggested next step: " + native.suggested_next_step);
    for (const item of native.evidence || []) evidence.push(record(item.ref, item.source, item.observed_at || ""));
  }

  return {
    engine: "vishn-founder-workspace",
    mode: "evidence_grounded_native",
    answer: lines.join("\n"),
    evidence,
    limitations: ["Answers are limited to records currently persisted in this runtime.", "No external web search or foundation-model inference is performed by this endpoint."],
    generated_at: new Date().toISOString()
  };
}
