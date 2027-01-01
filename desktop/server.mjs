import http from "node:http";
import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { answerFounderMessage } from "./runtime/engine/founder-conversation.js";
import { LearningStore, FileBackend, inspectLearningEventChain } from "./runtime/engine/learning/store.js";
import { TrainingEngine } from "./runtime/engine/learning/training-engine.js";
import { runAutonomousResearchCycle } from "./runtime/engine/autonomous-research.js";
import { buildSelfModel } from "./runtime/engine/self-model.js";
import { createCrossrefSearch } from "./runtime/engine/literature-retrieval.js";

const MAX_BODY = 2 * 1024 * 1024;
const now = () => new Date().toISOString();
const clone = value => JSON.parse(JSON.stringify(value));

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}
async function writeJsonAtomic(file, value) {
  const temp = file + ".tmp";
  await fs.writeFile(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fs.rename(temp, file);
}
function send(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  res.end(JSON.stringify(value));
}
async function bodyJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > MAX_BODY) throw Object.assign(new Error("Request too large."), { status: 413 });
  }
  try { return raw ? JSON.parse(raw) : {}; }
  catch { throw Object.assign(new Error("Invalid JSON."), { status: 400 }); }
}

export async function startLocalVishnServer({ dataDir, appDir }) {
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  const stateFile = path.join(dataDir, "vishn-workspace.json");
  let state = await readJson(stateFile, {
    schema_version: 1,
    created_at: now(),
    conversation: [],
    objectives: [],
    documents: [],
    notes: [],
    research_cycles: []
  });
  if (!Array.isArray(state.research_cycles)) state.research_cycles = [];
  let learningStore = null;
  let trainingEngine = null;
  let learningDiagnostic = { state: "not_initialized" };
  try {
    learningStore = new LearningStore(new FileBackend(path.join(dataDir, "learning")));
    learningDiagnostic = { state: "healthy", ...learningStore.verifyChain() };
  } catch (error) {
    learningDiagnostic = { state: "read_only_recovery_required", message: error.message };
  }
  if (learningStore) {
    trainingEngine = new TrainingEngine({ store: learningStore, autoAssessOnStart: true, retentionDelayMs: 60_000 });
  }
  // Autonomous native training runs while the desktop process is open. It is deliberately
  // bounded to the registered synthetic DSL curriculum; it does not imply general-model learning.
  const autonomyKickoff = trainingEngine ? setTimeout(() => {
    void trainingEngine.tickScheduler({ allowExternalTraining: false });
  }, 10_000) : null;
  const searchSources = createCrossrefSearch({ timeoutMs: 8000, maxResponseChars: 512000, minRelevance: 0.25 });
  let researchBusy = false;
  const runResearchTick = async () => {
    if (researchBusy) return { status: "already_running" };
    researchBusy = true;
    try {
      return await runAutonomousResearchCycle({
        self_model: buildSelfModel(),
        open_questions: state.objectives.filter(item => item.status === "open").map(item => ({
          id: item.id, question: item.question, severity: "high"
        })),
        max_gaps: 8,
        max_sources_per_gap: 3
      }, {
        searchSources,
        persist: async record => {
          state.research_cycles.unshift(record);
          state.research_cycles = state.research_cycles.slice(0, 50);
          await persist();
        }
      });
    } finally { researchBusy = false; }
  };
  const researchKickoff = setTimeout(() => { void runResearchTick().catch(() => {}); }, 30_000);
  const researchTimer = setInterval(() => { void runResearchTick().catch(() => {}); }, 60 * 60 * 1000);
  const autonomyTimer = trainingEngine ? setInterval(() => {
    void trainingEngine.tickScheduler({ allowExternalTraining: false });
  }, 15 * 60 * 1000) : null;
  autonomyKickoff?.unref?.();
  autonomyTimer?.unref?.();

  const persist = () => writeJsonAtomic(stateFile, state);
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/") {
        const html = await fs.readFile(path.join(appDir, "index.html"));
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:" });
        return res.end(html);
      }
      if (req.method === "GET" && url.pathname === "/api/status") {
        return send(res, 200, {
          ok: true,
          runtime: "device_local",
          intelligence: "bounded_native_founder_dialogue",
          data_directory: dataDir,
          conversation_turns: state.conversation.length,
          research_objectives: state.objectives.length,
          documents: state.documents.length,
          learning: learningDiagnostic,
          external_network_required: false,
          model_provider: null,
          learning_scheduler: trainingEngine?.getStatus().scheduler || null,
          research_cycles: state.research_cycles.length,
          research_last_cycle_at: state.research_cycles[0]?.generated_at || null
        });
      }
      if (req.method === "GET" && url.pathname === "/api/conversation") {
        return send(res, 200, { turns: state.conversation.slice(-200) });
      }
      if (req.method === "POST" && url.pathname === "/api/conversation") {
        const input = await bodyJson(req);
        const message = typeof input.message === "string" ? input.message.trim() : "";
        if (!message || message.length > 4000) return send(res, 400, { error: "Message must contain 1–4,000 characters." });
        const userTurn = { id: randomUUID(), role: "user", content: message, created_at: now(), evidence: [] };
        const research = {
          objectives: Object.fromEntries(state.objectives.map(item => [item.id, item])),
          hypotheses: {}, experiments: {}, results: {}, findings: {}
        };
        const answer = answerFounderMessage(message, {
          research,
          jobs: [],
          learningStatus: learningDiagnostic,
          capabilities: { mode: "local_device" },
          previousTurns: state.conversation.slice(-20)
        });
        const assistantTurn = { id: randomUUID(), role: "assistant", content: answer.answer, created_at: now(), evidence: answer.evidence || [], mode: answer.mode };
        state.conversation.push(userTurn, assistantTurn);
        state.conversation = state.conversation.slice(-400);
        await persist();
        return send(res, 200, { user: userTurn, assistant: assistantTurn });
      }
      if (req.method === "GET" && url.pathname === "/api/research") {
        return send(res, 200, { cycles: state.research_cycles.slice(0, 20), running: researchBusy, source_boundary: "Crossref bibliographic metadata only; sources are retrieved_unverified until full-text review and independent verification." });
      }
      if (req.method === "POST" && url.pathname === "/api/research/tick") {
        const result = await runResearchTick();
        return send(res, 200, { result, running: researchBusy });
      }
      if (req.method === "GET" && url.pathname === "/api/objectives") {
        return send(res, 200, { objectives: state.objectives });
      }
      if (req.method === "POST" && url.pathname === "/api/objectives") {
        const input = await bodyJson(req);
        const title = typeof input.title === "string" ? input.title.trim() : "";
        const question = typeof input.question === "string" ? input.question.trim() : "";
        const scope = typeof input.scope === "string" ? input.scope.trim() : "";
        if (!title || !question || !scope || title.length > 180 || question.length > 2000 || scope.length > 2000) {
          return send(res, 400, { error: "Provide a title, research question and bounded scope." });
        }
        const item = { id: randomUUID(), title, question, scope, status: "open", created_at: now(), updated_at: now(), evidence: [] };
        state.objectives.unshift(item);
        await persist();
        return send(res, 201, { objective: item });
      }
      if (req.method === "POST" && url.pathname === "/api/documents") {
        const input = await bodyJson(req);
        const name = typeof input.name === "string" ? input.name.trim().slice(0, 180) : "Untitled";
        const content = typeof input.content === "string" ? input.content : "";
        if (!content.trim() || content.length > 1_000_000) return send(res, 400, { error: "Document must contain text and stay below 1 MB." });
        const document = { id: randomUUID(), name, content, characters: content.length, created_at: now() };
        state.documents.unshift(document);
        state.documents = state.documents.slice(0, 100);
        await persist();
        return send(res, 201, { document: { ...document, content: undefined } });
      }
      if (req.method === "GET" && url.pathname === "/api/documents") {
        return send(res, 200, { documents: state.documents.map(({ content, ...meta }) => meta) });
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/documents/")) {
        const id = url.pathname.split("/").at(-1);
        const document = state.documents.find(item => item.id === id);
        return document ? send(res, 200, { document }) : send(res, 404, { error: "Document not found." });
      }
      if (req.method === "GET" && url.pathname === "/api/learning") {
        return send(res, 200, {
          diagnostic: learningDiagnostic,
          available: Boolean(learningStore),
          summary: learningStore ? learningStore.publicSummary() : null,
          training: trainingEngine ? trainingEngine.getStatus() : null,
          scope: "Native autonomous training is limited to registered synthetic program-induction tasks; it does not train a general-purpose language model."
        });
      }
      if (req.method === "POST" && url.pathname === "/api/learning/tick") {
        if (!trainingEngine) return send(res, 503, { error: "Learning store is unavailable; autonomous training is disabled." });
        const result = await trainingEngine.tickScheduler({ allowExternalTraining: false });
        return send(res, 200, { result, training: trainingEngine.getStatus() });
      }
      if (req.method === "POST" && url.pathname === "/api/learning/pause") {
        if (!trainingEngine) return send(res, 503, { error: "Learning store is unavailable; scheduler controls are disabled." });
        const input = await bodyJson(req);
        if (typeof input.paused !== "boolean") return send(res, 400, { error: "paused must be a boolean." });
        const result = trainingEngine.setSchedulerPaused(input.paused, input.reason || "Founder setting", "founder");
        return send(res, 200, { result, training: trainingEngine.getStatus() });
      }
      return send(res, 404, { error: "Route not found." });
    } catch (error) {
      return send(res, error.status || 500, { error: error.message || "Local runtime error." });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return { port: server.address().port, close: () => {
    if (autonomyKickoff) clearTimeout(autonomyKickoff);
    if (autonomyTimer) clearInterval(autonomyTimer);
    clearTimeout(researchKickoff);
    clearInterval(researchTimer);
    return new Promise(resolve => server.close(resolve));
  } };
}
