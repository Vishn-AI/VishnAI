import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

const Entry = z.object({
  tenantId: z.string().min(1).max(128),
  source: z.enum(["finops", "receivables"]),
  sourceRef: z.string().min(1).max(256),
  amountUsd: z.number().finite().positive(),
  evidence: z.record(z.string(), z.unknown()),
  verifiedBy: z.string().min(1).max(128)
});

export class Ledger {
  constructor(private readonly db: Database.Database, private readonly feeRate = 0.2) {
    if (!(feeRate >= 0 && feeRate <= 0.5)) throw new Error("feeRate must be between 0 and 0.5");
    db.exec(`
      CREATE TABLE IF NOT EXISTS verified_ledger (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, source TEXT NOT NULL,
        source_ref TEXT NOT NULL, amount_usd REAL NOT NULL, fee_usd REAL NOT NULL,
        evidence_json TEXT NOT NULL, evidence_hash TEXT NOT NULL,
        verified_by TEXT NOT NULL, created_at TEXT NOT NULL,
        UNIQUE(tenant_id, source, source_ref)
      );
      CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON verified_ledger
      BEGIN SELECT RAISE(ABORT, 'verified ledger is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON verified_ledger
      BEGIN SELECT RAISE(ABORT, 'verified ledger is append-only'); END;
    `);
  }

  record(input: unknown): { id: string; feeUsd: number; inserted: boolean } {
    const p = Entry.parse(input);
    const evidenceJson = JSON.stringify(p.evidence, Object.keys(p.evidence).sort());
    const evidenceHash = createHash("sha256").update(evidenceJson).digest("hex");
    const id = randomUUID();
    const feeUsd = Math.round(p.amountUsd * this.feeRate * 100) / 100;
    const result = this.db.prepare(`
      INSERT OR IGNORE INTO verified_ledger
      (id,tenant_id,source,source_ref,amount_usd,fee_usd,evidence_json,evidence_hash,verified_by,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `).run(id, p.tenantId, p.source, p.sourceRef, p.amountUsd, feeUsd, evidenceJson,
      evidenceHash, p.verifiedBy, new Date().toISOString());
    const row = this.db.prepare("SELECT id, fee_usd AS feeUsd FROM verified_ledger WHERE tenant_id=? AND source=? AND source_ref=?")
      .get(p.tenantId, p.source, p.sourceRef) as { id: string; feeUsd: number };
    return { id: row.id, feeUsd: row.feeUsd, inserted: result.changes === 1 };
  }

  summary(tenantId: string): { verifiedValueUsd: number; performanceFeeUsd: number; entries: number } {
    const row = this.db.prepare(`
      SELECT COALESCE(SUM(amount_usd),0) AS verifiedValueUsd,
             COALESCE(SUM(fee_usd),0) AS performanceFeeUsd, COUNT(*) AS entries
      FROM verified_ledger WHERE tenant_id=?
    `).get(tenantId) as { verifiedValueUsd: number; performanceFeeUsd: number; entries: number };
    return row;
  }

  list(tenantId: string): unknown[] {
    return this.db.prepare("SELECT id,source,source_ref AS sourceRef,amount_usd AS amountUsd,fee_usd AS feeUsd,evidence_hash AS evidenceHash,verified_by AS verifiedBy,created_at AS createdAt FROM verified_ledger WHERE tenant_id=? ORDER BY created_at DESC")
      .all(tenantId);
  }
}
