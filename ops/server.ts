import Fastify from "fastify";
import cron from "node-cron";
import Database from "better-sqlite3";
import { timingSafeEqual, createHmac } from "node:crypto";
import { z } from "zod";
import { Guardrails } from "./guardrails.js";
import { analyzeBillingCsv, savingsReport } from "./finops_engine.js";
import { buildRecoveryDrafts } from "./recovery_engine.js";
import { Ledger } from "./ledger.js";

const env = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  HOST: z.string().default("127.0.0.1"),
  DATABASE_PATH: z.string().default("./ledger.db"),
  ADMIN_TOKEN: z.string().min(24),
  WEBHOOK_SECRET: z.string().min(24),
  FEE_RATE: z.coerce.number().min(0).max(0.5).default(0.2)
}).parse(process.env);

const db = new Database(env.DATABASE_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
const guardrails = new Guardrails(db);
const ledger = new Ledger(db, env.FEE_RATE);
const app = Fastify({ logger: true, bodyLimit: 2_000_000 });

function secureEqual(a: string, b: string): boolean {
  const aa = Buffer.from(a); const bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
function auth(header?: string): boolean {
  const token = header?.startsWith("Bearer ") ? header.slice(7) : "";
  return secureEqual(token, env.ADMIN_TOKEN);
}
function verifyWebhook(raw: string, signature?: string): boolean {
  if (!signature) return false;
  const expected = createHmac("sha256", env.WEBHOOK_SECRET).update(raw).digest("hex");
  return secureEqual(expected, signature);
}

app.get("/health", async () => ({ status: "ok", service: "vishn-ops-sentinel", mode: "approval-gated" }));

app.addHook("preHandler", async (request, reply) => {
  if (request.url === "/health" || request.url === "/webhooks/events") return;
  if (!auth(request.headers.authorization)) return reply.code(401).send({ error: "unauthorised" });
});

app.post("/api/finops/analyze", async (request, reply) => {
  const body = z.object({ csv: z.string().min(1).max(1_500_000) }).safeParse(request.body);
  if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
  const report = savingsReport(analyzeBillingCsv(body.data.csv));
  const policy = report.findings.map(f => guardrails.evaluate({
    tenantId: f.tenantId, action: "cloud_remediation", resourceId: f.resourceId,
    monthlySavingsUsd: f.estimatedMonthlySavingsUsd, dryRun: true
  }));
  return { ...report, policy };
});

app.post("/api/recovery/drafts", async (request, reply) => {
  const body = z.object({ invoices: z.array(z.unknown()).max(500) }).safeParse(request.body);
  if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
  const drafts = buildRecoveryDrafts(body.data.invoices);
  const decisions = drafts.map(d => guardrails.evaluate({
    tenantId: d.tenantId, action: "invoice_email", recipient: d.recipientEmail,
    amountUsd: 0, dryRun: true
  }));
  return { drafts, decisions, dispatchEnabled: false };
});

app.post("/api/ledger/verified", async (request, reply) => {
  const body = z.object({
    tenantId: z.string().min(1), source: z.enum(["finops", "receivables"]),
    sourceRef: z.string().min(1), amountUsd: z.number().positive(),
    evidence: z.record(z.string(), z.unknown()), verifiedBy: z.string().min(1)
  }).safeParse(request.body);
  if (!body.success) return reply.code(400).send({ error: body.error.flatten() });
  const decision = guardrails.evaluate({ tenantId: body.data.tenantId, action: "ledger_write",
    amountUsd: body.data.amountUsd, dryRun: false });
  if (!decision.allowed) return reply.code(403).send(decision);
  return ledger.record(body.data);
});

app.get("/api/ledger/:tenantId", async (request) => {
  const { tenantId } = z.object({ tenantId: z.string().min(1) }).parse(request.params);
  return { summary: ledger.summary(tenantId), entries: ledger.list(tenantId) };
});

app.post("/webhooks/events", async (request, reply) => {
  const raw = JSON.stringify(request.body ?? {});
  if (!verifyWebhook(raw, request.headers["x-vishn-signature"] as string | undefined))
    return reply.code(401).send({ error: "invalid signature" });
  const event = z.object({ type: z.string(), tenantId: z.string().min(1), reference: z.string().min(1) }).safeParse(request.body);
  if (!event.success) return reply.code(400).send({ error: event.error.flatten() });
  db.prepare("CREATE TABLE IF NOT EXISTS inbound_events (id INTEGER PRIMARY KEY, tenant_id TEXT, type TEXT, reference TEXT, received_at TEXT, UNIQUE(tenant_id,type,reference))")
    .run();
  db.prepare("INSERT OR IGNORE INTO inbound_events (tenant_id,type,reference,received_at) VALUES (?,?,?,?)")
    .run(event.data.tenantId, event.data.type, event.data.reference, new Date().toISOString());
  return reply.code(202).send({ accepted: true });
});

async function scheduledScan() {
  // Scheduled scans only inspect records explicitly staged by a tenant. They do not
  // connect to cloud providers, send email, alter resources, or create ledger value.
  app.log.info("scheduled sentinel tick: awaiting tenant-authorised source ingestion");
}
cron.schedule("*/15 * * * *", () => { void scheduledScan(); });

const close = async () => { await app.close(); db.close(); };
process.on("SIGINT", () => { void close().finally(() => process.exit(0)); });
process.on("SIGTERM", () => { void close().finally(() => process.exit(0)); });

try {
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (error) {
  app.log.error(error);
  db.close();
  process.exit(1);
}
