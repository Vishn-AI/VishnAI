import Fastify from "fastify";
import cron from "node-cron";
import Database from "better-sqlite3";
import { timingSafeEqual, createHmac } from "node:crypto";
import { z } from "zod";
import { Guardrails } from "./guardrails.js";
import { analyzeBillingCsv, savingsReport } from "./finops_engine.js";
import { buildRecoveryDrafts } from "./recovery_engine.js";
import { Ledger } from "./ledger.js";
import { fetchAwsMonthlyCosts } from "./connectors/aws_cost.js";
import { fetchStripeOpenInvoices } from "./connectors/stripe_invoices.js";

const env=z.object({
  PORT:z.coerce.number().int().min(1).max(65535).default(8787),
  HOST:z.string().default("127.0.0.1"), DATABASE_PATH:z.string().default("./ledger.db"),
  ADMIN_TOKEN:z.string().min(24), WEBHOOK_SECRET:z.string().min(24),
  FEE_RATE:z.coerce.number().min(0).max(0.5).default(0.2),
  AWS_REGION:z.string().default("us-east-1"), STRIPE_SECRET_KEY:z.string().optional(), DEFAULT_TENANT_ID:z.string().min(1).max(128).optional()
}).parse(process.env);
const db=new Database(env.DATABASE_PATH);
db.pragma("journal_mode = WAL"); db.pragma("foreign_keys = ON");
const guardrails=new Guardrails(db), ledger=new Ledger(db,env.FEE_RATE);
const app=Fastify({logger:true,bodyLimit:2_000_000});
function secureEqual(a:string,b:string):boolean {
  const aa=Buffer.from(a),bb=Buffer.from(b);
  return aa.length===bb.length && timingSafeEqual(aa,bb);
}
function auth(header?:string,queryToken?:string):boolean {
  const token=header?.startsWith("Bearer ")?header.slice(7):(queryToken??"");
  return secureEqual(token,env.ADMIN_TOKEN);
}
function verifyWebhook(raw:string,signature?:string):boolean {
  if(!signature)return false;
  return secureEqual(createHmac("sha256",env.WEBHOOK_SECRET).update(raw).digest("hex"),signature);
}
const dashboardHtml=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vishn Ops — Operator Console</title>
<style>
:root{color-scheme:dark;font:15px/1.5 Inter,ui-sans-serif,system-ui;background:#090b10;color:#e8edf5}*{box-sizing:border-box}body{margin:0}header{padding:26px max(24px,calc((100vw - 1100px)/2));border-bottom:1px solid #252b37;background:#0d1119}main{max-width:1100px;margin:30px auto;padding:0 22px}.muted{color:#9ba7b8}.panel{background:#111722;border:1px solid #283243;border-radius:12px;padding:18px;margin:16px 0}.row{display:flex;gap:12px;flex-wrap:wrap;align-items:center}.card{border-top:1px solid #283243;padding:14px 0}.btn{background:#d5a968;color:#17130d;border:0;border-radius:7px;padding:9px 13px;font-weight:650;cursor:pointer}.reject{background:#333d4d;color:#fff}input{background:#080c13;border:1px solid #354155;color:#fff;padding:10px;border-radius:7px;min-width:280px}pre{white-space:pre-wrap;overflow-wrap:anywhere;color:#b8c5d8}.pill{font-size:12px;color:#d5a968}.error{color:#ff9b9b}
</style></head><body><header><strong>VISHN / OPERATIONS</strong><div class="muted">Operator approval console · actions remain gated</div></header><main>
<section class="panel"><h2>Access</h2><div class="row"><input id="token" type="password" placeholder="API bearer token" autocomplete="off"><button class="btn" id="connect">Connect</button><span id="status" class="muted">Not connected</span></div></section>
<section class="panel"><div class="row"><h2>Pending approvals</h2><button class="btn" id="refresh">Refresh</button></div><div id="approvals" class="muted">Connect to load approvals.</div></section>
<section class="panel"><h2>Verified value ledger</h2><div class="row"><input id="tenant" placeholder="Tenant ID"><button class="btn" id="ledgerBtn">Load ledger</button></div><pre id="ledger" class="muted"></pre></section>
<script>
const $=id=>document.getElementById(id);let token="";
async function api(path,options={}){const response=await fetch(path,{...options,headers:{"content-type":"application/json","authorization":"Bearer "+token,...(options.headers||{})}});const data=await response.json();if(!response.ok)throw Error(data.error||response.statusText);return data}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
async function refresh(){const host=$("approvals");try{const rows=await api("/api/approvals");host.innerHTML=rows.length?rows.map(item=>'<article class="card"><div class="row"><b>'+esc(item.kind)+'</b><span class="pill">'+esc(item.status)+'</span><span class="muted">'+esc(item.tenantId)+'</span></div><pre>'+esc(JSON.stringify(item.payload,null,2))+'</pre>'+(item.status==="pending"?'<div class="row"><button class="btn" data-id="'+esc(item.id)+'" data-status="approved">Approve &amp; Queue</button><button class="btn reject" data-id="'+esc(item.id)+'" data-status="rejected">Reject</button></div>':'')+'</article>').join(""):"No approval requests.";host.querySelectorAll("button[data-id]").forEach(btn=>btn.addEventListener("click",async()=>{try{await api("/api/approvals/"+encodeURIComponent(btn.dataset.id),{method:"POST",body:JSON.stringify({status:btn.dataset.status,actor:"dashboard-operator"})});await refresh()}catch(e){alert(e.message)}}))}catch(e){host.innerHTML='<span class="error">'+esc(e.message)+'</span>'}}
$("connect").onclick=async()=>{token=$("token").value;try{await api("/api/approvals");$("status").textContent="Connected";await refresh()}catch(e){$("status").textContent=e.message;token=""}};
$("refresh").onclick=refresh;
$("ledgerBtn").onclick=async()=>{try{$("ledger").textContent=JSON.stringify(await api("/api/ledger/"+encodeURIComponent($("tenant").value)),null,2)}catch(e){$("ledger").textContent=e.message}};
</script></main></body></html>`;

app.get("/health",async()=>({status:"ok",service:"vishn-ops-sentinel",mode:"approval-gated"}));
app.get("/dashboard",async(_request,reply)=>reply.type("text/html; charset=utf-8").send(dashboardHtml));
app.addHook("preHandler",async(request,reply)=>{
  if(request.url==="/health"||request.url==="/dashboard"||request.url==="/webhooks/events")return;
  const queryToken=(request.query as {token?:string})?.token;
  if(!auth(request.headers.authorization,queryToken))return reply.code(401).send({error:"unauthorised"});
});

app.post("/api/finops/analyze",async(request,reply)=>{
  const body=z.object({csv:z.string().min(1).max(1_500_000)}).safeParse(request.body);
  if(!body.success)return reply.code(400).send({error:body.error.flatten()});
  const report=savingsReport(analyzeBillingCsv(body.data.csv));
  const approvals=report.findings.map(f=>ledger.createApproval(f.tenantId,"finops_finding",f));
  return {...report,approvalIds:approvals};
});
app.post("/api/finops/aws-costs",async(request,reply)=>{
  const body=z.object({start:z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/),end:z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/)}).safeParse(request.body);
  if(!body.success)return reply.code(400).send({error:body.error.flatten()});
  try{return {provider:"aws-cost-explorer",rows:await fetchAwsMonthlyCosts({...body.data,region:env.AWS_REGION}),mode:"read_only_cost_data"}}
  catch(error){return reply.code(502).send({error:error instanceof Error?error.message:"AWS Cost Explorer request failed"})}
});
app.post("/api/recovery/stripe-invoices",async(request,reply)=>{
  const body=z.object({tenantId:z.string().min(1).max(128)}).safeParse(request.body);
  if(!body.success)return reply.code(400).send({error:body.error.flatten()});
  if(!env.STRIPE_SECRET_KEY)return reply.code(503).send({error:"STRIPE_SECRET_KEY is not configured"});
  try{
    const invoices=await fetchStripeOpenInvoices(env.STRIPE_SECRET_KEY);
    const drafts=buildRecoveryDrafts(invoices.filter(i=>i.dueDate&&i.customerEmail).map(i=>({
      tenantId:body.data.tenantId,invoiceId:i.id,customerName:i.customerName||"Customer",
      recipientEmail:i.customerEmail!,amount:i.amountDue,currency:i.currency,
      dueDate:i.dueDate!,status:i.status==="open"?"open":"paid"
    })));
    const approvalIds=drafts.map(d=>ledger.createApproval(d.tenantId,"invoice_recovery_draft",d));
    return {invoicesSeen:invoices.length,drafts,approvalIds,dispatchEnabled:false};
  }catch(error){return reply.code(502).send({error:error instanceof Error?error.message:"Stripe invoice fetch failed"})}
});
app.post("/api/recovery/drafts",async(request,reply)=>{
  const body=z.object({invoices:z.array(z.unknown()).max(500)}).safeParse(request.body);
  if(!body.success)return reply.code(400).send({error:body.error.flatten()});
  const drafts=buildRecoveryDrafts(body.data.invoices);
  const approvalIds=drafts.map(d=>ledger.createApproval(d.tenantId,"invoice_recovery_draft",d));
  return {drafts,approvalIds,dispatchEnabled:false};
});
app.get("/api/approvals",async()=>ledger.listApprovals());
app.post("/api/approvals/:id",async(request,reply)=>{
  const params=z.object({id:z.string().uuid()}).safeParse(request.params);
  const body=z.object({status:z.enum(["approved","rejected"]),actor:z.string().min(1).max(128),note:z.string().max(1000).optional()}).safeParse(request.body);
  if(!params.success||!body.success)return reply.code(400).send({error:"invalid approval request"});
  const changed=ledger.decideApproval(params.data.id,body.data.status,body.data.actor,body.data.note);
  if(!changed)return reply.code(409).send({error:"approval not found or already decided"});
  return {ok:true,id:params.data.id,status:body.data.status,execution:"not_performed",message:"Approval is recorded and audited. Cloud mutation and email dispatch are deliberately not enabled in this release."};
});
app.get("/api/approvals/:id/audit",async(request,reply)=>{
  const params=z.object({id:z.string().uuid()}).safeParse(request.params);
  if(!params.success)return reply.code(400).send({error:"invalid id"});
  return ledger.auditTrail(params.data.id);
});
app.post("/api/ledger/verified",async(request,reply)=>{
  const body=z.object({tenantId:z.string().min(1),source:z.enum(["finops","receivables"]),sourceRef:z.string().min(1),
    amountUsd:z.number().positive().max(100_000),evidence:z.record(z.string(),z.unknown()),verifiedBy:z.string().min(1)}).safeParse(request.body);
  if(!body.success)return reply.code(400).send({error:body.error.flatten()});
  const decision=guardrails.evaluate({tenantId:body.data.tenantId,action:"ledger_write",amountUsd:body.data.amountUsd,
    approvedBy:body.data.verifiedBy,dryRun:false});
  if(!decision.allowed)return reply.code(403).send(decision);
  return ledger.record(body.data);
});
app.get("/api/ledger/:tenantId",async(request)=>{
  const {tenantId}=z.object({tenantId:z.string().min(1)}).parse(request.params);
  return {summary:ledger.summary(tenantId),entries:ledger.list(tenantId)};
});
app.post("/webhooks/events",async(request,reply)=>{
  const raw=JSON.stringify(request.body??{});
  if(!verifyWebhook(raw,request.headers["x-vishn-signature"] as string|undefined))return reply.code(401).send({error:"invalid signature"});
  const event=z.object({type:z.string(),tenantId:z.string().min(1),reference:z.string().min(1)}).safeParse(request.body);
  if(!event.success)return reply.code(400).send({error:event.error.flatten()});
  db.prepare("CREATE TABLE IF NOT EXISTS inbound_events(id INTEGER PRIMARY KEY,tenant_id TEXT,type TEXT,reference TEXT,received_at TEXT,UNIQUE(tenant_id,type,reference))").run();
  db.prepare("INSERT OR IGNORE INTO inbound_events(tenant_id,type,reference,received_at) VALUES(?,?,?,?)")
    .run(event.data.tenantId,event.data.type,event.data.reference,new Date().toISOString());
  return reply.code(202).send({accepted:true});
});
async function scheduledScan(){
  const tenantId=env.DEFAULT_TENANT_ID;
  if(!tenantId){app.log.info("scheduled scan skipped: configure DEFAULT_TENANT_ID to enable tenant-scoped polling");return;}
  const now=new Date();
  const end=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1));
  const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,1));
  const period={start:start.toISOString().slice(0,10),end:end.toISOString().slice(0,10)};
  try{
    const rows=await fetchAwsMonthlyCosts({...period,region:env.AWS_REGION});
    const totalUsd=rows.reduce((sum,row)=>sum+(row.currency==="USD"?row.amount:0),0);
    ledger.createApproval(tenantId,"aws_monthly_cost_snapshot",{period,rows,totalUsd,currency:"USD",source:"AWS Cost Explorer"});
  }catch(error){app.log.warn({error},"scheduled AWS cost ingestion failed");}
  if(env.STRIPE_SECRET_KEY){
    try{
      const invoices=await fetchStripeOpenInvoices(env.STRIPE_SECRET_KEY);
      const drafts=buildRecoveryDrafts(invoices.filter(i=>i.dueDate&&i.customerEmail).map(i=>({
        tenantId,invoiceId:i.id,customerName:i.customerName||"Customer",recipientEmail:i.customerEmail!,
        amount:i.amountDue,currency:i.currency,dueDate:i.dueDate!,status:i.status==="open"?"open":"paid"
      })));
      for(const draft of drafts) ledger.createApproval(tenantId,"invoice_recovery_draft",draft);
    }catch(error){app.log.warn({error},"scheduled Stripe invoice ingestion failed");}
  }
}



// Start the local, approval-gated operations service and its bounded polling loop.
const scanSchedule = cron.schedule("*/15 * * * *", () => { void scheduledScan(); });
const shutdown = async () => {
  scanSchedule.stop();
  await app.close();
  db.close();
};
process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });
await app.listen({ port: env.PORT, host: env.HOST });
app.log.info({ host: env.HOST, port: env.PORT }, "Vishn operations sentinel listening");
void scheduledScan();
