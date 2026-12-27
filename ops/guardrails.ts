import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { z } from "zod";

export type ActionKind = "cloud_remediation" | "invoice_email" | "ledger_write";
export type Decision = { allowed: boolean; requiresApproval: boolean; reason: string; auditId: string };

const PolicyInput = z.object({
  tenantId: z.string().min(1).max(128),
  action: z.enum(["cloud_remediation", "invoice_email", "ledger_write"]),
  amountUsd: z.number().finite().nonnegative().default(0),
  monthlySavingsUsd: z.number().finite().nonnegative().default(0),
  resourceId: z.string().max(256).optional(),
  recipient: z.string().email().optional(),
  approvedBy: z.string().min(1).optional(),
  dryRun: z.boolean().default(true)
});

export class Guardrails {
  constructor(private readonly db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, action TEXT NOT NULL,
        decision TEXT NOT NULL, reason TEXT NOT NULL, payload_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TRIGGER IF NOT EXISTS policy_audit_no_update BEFORE UPDATE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'policy audit is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS policy_audit_no_delete BEFORE DELETE ON audit_log
      BEGIN SELECT RAISE(ABORT, 'policy audit is append-only'); END;
      CREATE TABLE IF NOT EXISTS tenant_allowlist (
        tenant_id TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL,
        PRIMARY KEY (tenant_id, action, target)
      );
    `);
  }

  allowTarget(tenantId: string, action: ActionKind, target: string): void {
    this.db.prepare("INSERT OR IGNORE INTO tenant_allowlist VALUES (?, ?, ?)").run(tenantId, action, target);
  }

  evaluate(input: unknown): Decision {
    const parsed = PolicyInput.safeParse(input);
    const auditId = randomUUID();
    if (!parsed.success) return this.audit(auditId, "invalid", "reject", parsed.error.message, input);
    const p = parsed.data;
    let allowed = false;
    let requiresApproval = true;
    let reason = "No policy matched.";

    if (p.action === "ledger_write") {
      allowed = p.amountUsd > 0 && p.amountUsd <= 100_000;
      requiresApproval = true;
      reason = allowed ? "Positive ledger entry is within the limit; named human verification is required. No payment is charged." : "Ledger amount must be positive and no greater than USD 100,000.";
    } else if (p.action === "invoice_email") {
      const allow = p.recipient ? this.db.prepare(
        "SELECT 1 FROM tenant_allowlist WHERE tenant_id=? AND action=? AND target=?"
      ).get(p.tenantId, p.action, p.recipient) : undefined;
      allowed = Boolean(allow) && p.amountUsd <= 100_000;
      requiresApproval = true;
      reason = allowed ? "Recipient is allowlisted; explicit human approval remains mandatory." : "Recipient is not allowlisted or amount exceeds policy ceiling.";
    } else if (p.action === "cloud_remediation") {
      const allow = p.resourceId ? this.db.prepare(
        "SELECT 1 FROM tenant_allowlist WHERE tenant_id=? AND action=? AND target=?"
      ).get(p.tenantId, p.action, p.resourceId) : undefined;
      allowed = Boolean(allow) && p.monthlySavingsUsd >= 10 && p.monthlySavingsUsd <= 100_000;
      requiresApproval = true;
      reason = allowed ? "Resource is allowlisted and savings estimate is bounded; this does not authorise destructive execution." : "Resource is not allowlisted or savings estimate is outside policy.";
    }

    if (p.dryRun) return this.audit(auditId, p.tenantId, allowed ? "dry_run_valid" : "reject", reason, p);
    if (requiresApproval && !p.approvedBy) return this.audit(auditId, p.tenantId, "approval_required", reason, p);
    return this.audit(auditId, p.tenantId, allowed ? "approved_for_review" : "reject", reason, p);
  }

  private audit(id: string, tenantId: string, decision: string, reason: string, payload: unknown): Decision {
    const payloadHash = createHash("sha256").update(JSON.stringify(payload ?? null)).digest("hex");
    this.db.prepare("INSERT INTO audit_log VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      id, tenantId, "policy_evaluation", decision, reason, payloadHash, new Date().toISOString()
    );
    return { allowed: decision === "dry_run_valid" || decision === "approved_for_review",
      requiresApproval: decision === "approval_required" || decision === "dry_run_valid",
      reason, auditId: id };
  }
}
