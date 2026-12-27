import { z } from "zod";

const Invoice = z.object({
  tenantId: z.string().min(1),
  invoiceId: z.string().min(1),
  customerName: z.string().min(1),
  recipientEmail: z.string().email(),
  currency: z.string().length(3).default("USD"),
  amount: z.number().finite().positive(),
  dueDate: z.string().datetime(),
  status: z.enum(["open", "paid", "void", "disputed"])
});

export type RecoveryDraft = {
  tenantId: string; invoiceId: string; recipientEmail: string; subject: string;
  body: string; escalation: "reminder" | "follow_up" | "final_review";
  requiresApproval: true; dispatch: "disabled";
};

export function buildRecoveryDrafts(rawInvoices: unknown[], now = new Date()): RecoveryDraft[] {
  const drafts: RecoveryDraft[] = [];
  for (const raw of rawInvoices) {
    const parsed = Invoice.safeParse(raw);
    if (!parsed.success) continue;
    const invoice = parsed.data;
    if (invoice.status !== "open") continue;
    const due = new Date(invoice.dueDate);
    const daysOverdue = Math.floor((now.getTime() - due.getTime()) / 86_400_000);
    if (daysOverdue < 1) continue;
    const escalation = daysOverdue >= 30 ? "final_review" : daysOverdue >= 14 ? "follow_up" : "reminder";
    const greeting = invoice.customerName.replace(/[<>\r\n]/g, "").slice(0, 120);
    const amount = new Intl.NumberFormat("en-US", { style: "currency", currency: invoice.currency }).format(invoice.amount);
    drafts.push({
      tenantId: invoice.tenantId, invoiceId: invoice.invoiceId,
      recipientEmail: invoice.recipientEmail,
      subject: `Payment status: invoice ${invoice.invoiceId}`,
      body: `Hello ${greeting},\n\nOur records show invoice ${invoice.invoiceId} for ${amount} was due on ${due.toISOString().slice(0, 10)}. Could you confirm its payment status or let us know if there is a dispute or processing issue?\n\nIf payment has already been sent, please share the remittance reference so the account can be reconciled.\n\nRegards,\nAccounts Receivable`,
      escalation, requiresApproval: true, dispatch: "disabled"
    });
  }
  return drafts;
}
