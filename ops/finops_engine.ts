import { z } from "zod";

const Row = z.object({
  tenantId: z.string().min(1),
  provider: z.enum(["aws", "gcp", "azure", "saas"]),
  resourceId: z.string().min(1),
  resourceType: z.string().min(1),
  monthlyCostUsd: z.coerce.number().finite().nonnegative(),
  utilizationPct: z.coerce.number().finite().min(0).max(100).optional(),
  lastUsedDays: z.coerce.number().finite().nonnegative().optional(),
  attached: z.coerce.boolean().optional(),
  seatsPurchased: z.coerce.number().int().nonnegative().optional(),
  seatsUsed: z.coerce.number().int().nonnegative().optional()
});

export type WasteFinding = {
  tenantId: string; provider: string; resourceId: string; resourceType: string;
  monthlyCostUsd: number; estimatedMonthlySavingsUsd: number; reason: string;
  remediation: { mode: "review_only"; description: string; command?: string };
};

export function analyzeBillingCsv(csv: string): WasteFinding[] {
  const lines = csv.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0]!.split(",").map(v => v.trim());
  const rows = lines.slice(1).map(line => {
    const cells = line.split(",");
    return Object.fromEntries(headers.map((h, i) => [h, cells[i]?.trim() ?? ""]));
  });
  return analyzeRows(rows);
}

export function analyzeRows(rawRows: unknown[]): WasteFinding[] {
  const findings: WasteFinding[] = [];
  for (const raw of rawRows) {
    const parsed = Row.safeParse(raw);
    if (!parsed.success) continue;
    const r = parsed.data;
    let reason: string | undefined;
    let savings = 0;
    if (r.provider === "saas" && r.seatsPurchased !== undefined && r.seatsUsed !== undefined && r.seatsPurchased > r.seatsUsed) {
      savings = r.monthlyCostUsd * (r.seatsPurchased - r.seatsUsed) / Math.max(1, r.seatsPurchased);
      reason = `${r.seatsPurchased - r.seatsUsed} unused seat(s) based on supplied seat export`;
    } else if (r.resourceType.toLowerCase().includes("volume") && r.attached === false) {
      savings = r.monthlyCostUsd;
      reason = "Unattached storage resource; verify owner and retention requirements";
    } else if (r.lastUsedDays !== undefined && r.lastUsedDays >= 30 && (r.utilizationPct ?? 0) <= 5) {
      savings = r.monthlyCostUsd;
      reason = "No recent use and utilization at or below 5%; verify workload schedule";
    }
    if (reason && savings > 0) findings.push({
      tenantId: r.tenantId, provider: r.provider, resourceId: r.resourceId,
      resourceType: r.resourceType, monthlyCostUsd: r.monthlyCostUsd,
      estimatedMonthlySavingsUsd: Math.round(savings * 100) / 100, reason,
      remediation: { mode: "review_only", description: "Create a human-reviewed change request. No cloud API or destructive command is executed." }
    });
  }
  return findings;
}

export function savingsReport(findings: WasteFinding[]) {
  const byTenant = new Map<string, number>();
  for (const item of findings) byTenant.set(item.tenantId, (byTenant.get(item.tenantId) ?? 0) + item.estimatedMonthlySavingsUsd);
  return { findings, estimatedMonthlySavingsUsd: Object.fromEntries(byTenant), status: "estimates_require_owner_verification" as const };
}
