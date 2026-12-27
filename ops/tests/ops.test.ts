import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { Guardrails } from "../guardrails.js";
import { Ledger } from "../ledger.js";
import { normalizeAwsCostGroups } from "../connectors/aws_cost.js";
import { normalizeStripeInvoice } from "../connectors/stripe_invoices.js";
import type Stripe from "stripe";

test("guardrails rejects non-allowlisted infrastructure targets",()=>{
  const db=new Database(":memory:"); const guard=new Guardrails(db);
  const result=guard.evaluate({tenantId:"t1",action:"cloud_remediation",resourceId:"i-123",monthlySavingsUsd:50,dryRun:true});
  assert.equal(result.allowed,false); db.close();
});
test("ledger is idempotent and computes the agreed fee rate",()=>{
  const db=new Database(":memory:"); const ledger=new Ledger(db,0.2);
  const input={tenantId:"t1",source:"finops",sourceRef:"finding-1",amountUsd:125,
    evidence:{invoice:"bill-1",verified:true},verifiedBy:"operator"};
  const first=ledger.record(input); const second=ledger.record(input);
  assert.equal(first.inserted,true); assert.equal(second.inserted,false);
  assert.equal(first.feeUsd,25); assert.equal(ledger.summary("t1").verifiedValueUsd,125);
  db.close();
});
test("approval queue records immutable decision trail",()=>{
  const db=new Database(":memory:"); const ledger=new Ledger(db);
  const id=ledger.createApproval("t1","test",{finding:"idle-volume"});
  assert.equal(ledger.decideApproval(id,"approved","operator"),true);
  assert.equal(ledger.decideApproval(id,"rejected","operator"),false);
  assert.equal((ledger.auditTrail(id) as unknown[]).length,2);
  db.close();
});
test("AWS connector normalizes grouped cost results",()=>{
  const rows=normalizeAwsCostGroups([{TimePeriod:{Start:"2026-12-01"},Groups:[{Keys:["Amazon EC2"],Metrics:{UnblendedCost:{Amount:"12.50",Unit:"USD"}}}]}]);
  assert.equal(rows[0]?.amount,12.5); assert.equal(rows[0]?.service,"Amazon EC2");
});
test("Stripe connector normalizes invoice minor units",()=>{
  const invoice={id:"in_1",customer:"cus_1",customer_email:"billing@example.com",customer_name:"Example",
    amount_due:12345,currency:"usd",due_date:1798761600,status:"open"} as unknown as Stripe.Invoice;
  const row=normalizeStripeInvoice(invoice);
  assert.equal(row.amountDue,123.45); assert.equal(row.currency,"USD"); assert.equal(row.customerId,"cus_1");
});
