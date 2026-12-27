import Fastify,{FastifyRequest} from "fastify";
import cron from "node-cron";
import Database from "better-sqlite3";
import fastifyRawBody from "fastify-raw-body";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { Guardrails,ActionKind } from "../guardrails.js";
import { Ledger } from "../ledger.js";
import { buildRecoveryDrafts } from "../recovery_engine.js";
import { fetchStripeOpenInvoices } from "../connectors/stripe_invoices.js";
import { Tenants } from "./tenants.js";
import { AwsRemediationExecutor } from "./executors/aws_remediate.js";
import { EmailDispatchExecutor,processStripePaymentWebhook } from "./executors/email_dispatch.js";

declare module "fastify" {
  interface FastifyRequest {
    tenantAuth?:{id:string;name:string;performanceFeePercent:number};
    adminAuth?:boolean;
  }
}
const env=z.object({
  PORT:z.coerce.number().int().min(1).max(65535).default(8787),
  HOST:z.string().default("127.0.0.1"),
  DATABASE_PATH:z.string().default("./ledger.db"),
  ADMIN_TOKEN:z.string().min(24),
  TENANT_ENCRYPTION_KEY:z.string().min(32),
  EXECUTION_MODE:z.enum(["live","dry_run"]).default("dry_run"),
  AWS_REGION:z.string().default("us-east-1")
}).parse(process.env);
const db=new Database(env.DATABASE_PATH);
db.pragma("journal_mode = WAL"); db.pragma("foreign_keys = ON");
const guardrails=new Guardrails(db),ledger=new Ledger(db),tenants=new Tenants(db,env.TENANT_ENCRYPTION_KEY);
const awsExecutor=new AwsRemediationExecutor(db,tenants,guardrails,ledger);
const emailExecutor=new EmailDispatchExecutor(db,tenants,guardrails,ledger);
const app=Fastify({logger:true,bodyLimit:2_000_000});
await app.register(fastifyRawBody,{field:"rawBody",global:false,encoding:false,runFirst:true,routes:["/webhooks/stripe"]});

function equalSecret(a:string,b:string):boolean{
  const left=Buffer.from(a),right=Buffer.from(b);
  return left.length===right.length&&timingSafeEqual(left,right);
}
function bearer(request:FastifyRequest):string{
  const value=request.headers.authorization;
  return value?.startsWith("Bearer ")?value.slice(7):"";
}
function isAdmin(request:FastifyRequest):boolean{return equalSecret(bearer(request),env.ADMIN_TOKEN);}
app.addHook("preHandler",async(request,reply)=>{
  const path=request.url.split("?")[0];
  if(path==="/health"||path==="/dashboard"||path==="/webhooks/stripe")return;
  if(isAdmin(request)){request.adminAuth=true;return;}
  const key=(request.headers["x-api-key"] as string|undefined)??bearer(request);
  const tenant=tenants.authenticate(key);
  if(tenant&&request.method==="GET"&&path==="/api/ledger/"+tenant.id){request.tenantAuth=tenant;return;}
  return reply.code(401).send({error:"unauthorised"});
});

const dashboardHtml=\`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vishn Ops</title>
<style>:root{color-scheme:dark;font:15px/1.5 system-ui;background:#090b10;color:#e8edf5}*{box-sizing:border-box}body{margin:0}header{padding:24px max(22px,calc((100vw - 1080px)/2));border-bottom:1px solid #293244}main{max-width:1080px;margin:28px auto;padding:0 20px}.panel{background:#111722;border:1px solid #293244;border-radius:12px;padding:18px;margin:16px 0}.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.muted{color:#9ba7b8}input,select{background:#080c13;color:#fff;border:1px solid #39465b;border-radius:6px;padding:10px;min-width:190px}.btn{background:#d5a968;color:#17130d;border:0;border-radius:6px;padding:9px 13px;font-weight:650;cursor:pointer}.reject{background:#394354;color:white}.item{border-top:1px solid #293244;padding:14px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere;color:#bac7d9}</style></head><body>
<header><b>VISHN / OPERATIONS</b><div class="muted">Tenant-isolated operations · approval-gated execution · mode: \${env.EXECUTION_MODE}</div></header><main>
<section class="panel"><h2>Administrator access</h2><div class="row"><input id="token" type="password" placeholder="Admin bearer token"><button class="btn" id="connect">Connect</button><span id="status" class="muted">Not connected</span></div></section>
<section class="panel"><h2>Onboard a tenant</h2><div class="row"><input id="tenantName" placeholder="Company name"><input id="fee" type="number" min="0" max="50" step=".1" value="20"><input id="awsId" placeholder="AWS access key (optional)"><input id="awsSecret" type="password" placeholder="AWS secret (optional)"><input id="stripe" type="password" placeholder="Stripe secret (optional)"><input id="resend" type="password" placeholder="Resend key (optional)"><input id="from" placeholder="Verified sender email"><button class="btn" id="createTenant">Create tenant</button></div><pre id="tenantResult"></pre><div id="tenantList" class="muted"></div></section>
<section class="panel"><h2>Resource allowlist</h2><div class="row"><input id="allowTenant" placeholder="Tenant ID"><select id="allowAction"><option value="cloud_remediation">Cloud remediation</option><option value="invoice_email">Invoice email</option></select><input id="allowTarget" placeholder="Exact resource ID or recipient"><button class="btn" id="allowBtn">Allow target</button></div><pre id="allowResult"></pre></section>
<section class="panel"><div class="row"><h2>Approvals</h2><button class="btn" id="refresh">Refresh</button></div><div id="approvals" class="muted">Connect to load approvals.</div></section>
<section class="panel"><h2>Verified value ledger</h2><div class="row"><input id="ledgerTenant" placeholder="Tenant ID"><button class="btn" id="ledgerBtn">Load ledger</button></div><pre id="ledger"></pre></section>
<script>
const $=id=>document.getElementById(id);let token="";
async function api(path,options={}){const response=await fetch(path,{...options,headers:{"content-type":"application/json","authorization":"Bearer "+token,...(options.headers||{})}});const data=await response.json();if(!response.ok)throw Error(data.error||response.statusText);return data}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
async function refresh(){try{const rows=await api("/api/approvals");$("approvals").innerHTML=rows.length?rows.map(item=>'<article class="item"><b>'+esc(item.kind)+'</b> · '+esc(item.status)+' · '+esc(item.tenantId)+'<pre>'+esc(JSON.stringify(item.payload,null,2))+'</pre>'+(item.status==="pending"?'<div class="row"><button class="btn" data-id="'+esc(item.id)+'" data-status="approved">Approve &amp; Execute</button><button class="btn reject" data-id="'+esc(item.id)+'" data-status="rejected">Reject</button></div>':'')+'</article>').join(""):"No approvals";$("approvals").querySelectorAll("button[data-id]").forEach(b=>b.onclick=async()=>{try{const result=await api("/api/approvals/"+encodeURIComponent(b.dataset.id),{method:"POST",body:JSON.stringify({status:b.dataset.status,actor:"dashboard-operator"})});alert(JSON.stringify(result));await refresh()}catch(e){alert(e.message)}})}catch(e){$("approvals").textContent=e.message}}
$("connect").onclick=async()=>{token=$("token").value;try{await api("/api/tenants");$("status").textContent="Connected";await refresh();await listTenants()}catch(e){$("status").textContent=e.message;token=""}};
$("refresh").onclick=refresh;
async function listTenants(){const rows=await api("/api/tenants");$("tenantList").textContent=rows.map(t=>t.name+" · "+t.id+" · "+t.performanceFeePercent+"%").join("\\n")}
$("createTenant").onclick=async()=>{try{const credentials={};if($("awsId").value&&$("awsSecret").value)credentials.aws={accessKeyId:$("awsId").value,secretAccessKey:$("awsSecret").value};if($("stripe").value)credentials.stripeSecretKey=$("stripe").value;if($("resend").value)credentials.resendApiKey=$("resend").value;if($("from").value)credentials.fromEmail=$("from").value;const result=await api("/api/tenants",{method:"POST",body:JSON.stringify({name:$("tenantName").value,performanceFeePercent:Number($("fee").value),credentials})});$("tenantResult").textContent="Copy this API key now. It cannot be retrieved again.\\n"+JSON.stringify(result,null,2);await listTenants()}catch(e){$("tenantResult").textContent=e.message}};
$("allowBtn").onclick=async()=>{try{$("allowResult").textContent=JSON.stringify(await api("/api/tenants/"+encodeURIComponent($("allowTenant").value)+"/allow-target",{method:"POST",body:JSON.stringify({action:$("allowAction").value,target:$("allowTarget").value})}),null,2)}catch(e){$("allowResult").textContent=e.message}};
$("ledgerBtn").onclick=async()=>{try{$("ledger").textContent=JSON.stringify(await api("/api/ledger/"+encodeURIComponent($("ledgerTenant").value)),null,2)}catch(e){$("ledger").textContent=e.message}};
</script></main></body></html>\`;

app.get("/health",async()=>({status:"ok",service:"vishn-ops",executionMode:env.EXECUTION_MODE}));
app.get("/dashboard",async(_request,reply)=>reply.type("text/html; charset=utf-8").send(dashboardHtml));
app.get("/api/tenants",async()=>tenants.list());
app.post("/api/tenants",async(request,reply)=>{
  try{return reply.code(201).send({...tenants.create(request.body),warning:"The API key is shown once; credentials are encrypted at rest."});}
  catch(error){return reply.code(400).send({error:error instanceof Error?error.message:"invalid tenant input"});}
});
app.post("/api/tenants/:id/allow-target",async(request,reply)=>{
  const params=z.object({id:z.string().uuid()}).safeParse(request.params);
  const body=z.object({action:z.enum(["cloud_remediation","invoice_email"]),target:z.string().trim().min(1).max(256)}).safeParse(request.body);
  if(!params.success||!body.success)return reply.code(400).send({error:"invalid allowlist request"});
  if(!tenants.get(params.data.id))return reply.code(404).send({error:"tenant not found"});
  guardrails.allowTarget(params.data.id,body.data.action as ActionKind,body.data.target);
  return {ok:true,tenantId:params.data.id,action:body.data.action,target:body.data.target};
});
app.post("/api/remediation/requests",async(request,reply)=>{
  const body=z.object({tenantId:z.string().uuid(),resourceType:z.enum(["ebs_volume","ec2_instance"]),resourceId:z.string().min(1).max(256),
    region:z.string().min(1).optional(),estimatedMonthlySavingsUsd:z.number().finite().min(10).max(100000),confirmDestructive:z.literal(true)}).safeParse(request.body);
  if(!body.success)return reply.code(400).send({error:body.error.flatten()});
  if(!tenants.get(body.data.tenantId))return reply.code(404).send({error:"tenant not found"});
  const id=ledger.createApproval(body.data.tenantId,"cloud_remediation",body.data);
  return reply.code(202).send({approvalId:id,status:"pending",executionMode:env.EXECUTION_MODE});
});
app.get("/api/approvals",async()=>ledger.listApprovals());
app.post("/api/approvals/:id",async(request,reply)=>{
  const params=z.object({id:z.string().uuid()}).safeParse(request.params);
  const body=z.object({status:z.enum(["approved","rejected"]),actor:z.string().min(1).max(128),note:z.string().max(1000).optional()}).safeParse(request.body);
  if(!params.success||!body.success)return reply.code(400).send({error:"invalid approval request"});
  const row=db.prepare("SELECT id,tenant_id AS tenantId,kind,status FROM approval_queue WHERE id=?").get(params.data.id) as {id:string;tenantId:string;kind:string;status:string}|undefined;
  if(!row)return reply.code(404).send({error:"approval not found"});
  if(row.status==="pending"){
    if(!ledger.decideApproval(row.id,body.data.status,body.data.actor,body.data.note))return reply.code(409).send({error:"approval state changed concurrently"});
  }else if(row.status!==body.data.status)return reply.code(409).send({error:"approval already decided"});
  if(body.data.status==="rejected")return {ok:true,id:row.id,status:"rejected",executed:false};
  try{
    if(row.kind==="cloud_remediation")return {ok:true,id:row.id,status:"approved",execution:await awsExecutor.execute(row.id,body.data.actor)};
    if(row.kind==="invoice_recovery_draft")return {ok:true,id:row.id,status:"approved",execution:await emailExecutor.dispatch(row.id,body.data.actor)};
    return {ok:true,id:row.id,status:"approved",execution:"approval_recorded_no_executor_registered_for_this_action"};
  }catch(error){request.log.error({error,approvalId:row.id},"approved executor failed");return reply.code(502).send({error:error instanceof Error?error.message:"executor failed",approvalId:row.id,approvalStatus:"approved"});}
});
app.get("/api/approvals/:id/audit",async(request,reply)=>{
  const params=z.object({id:z.string().uuid()}).safeParse(request.params);
  if(!params.success)return reply.code(400).send({error:"invalid approval id"});
  return ledger.auditTrail(params.data.id);
});
app.get("/api/ledger/:tenantId",async(request,reply)=>{
  const {tenantId}=z.object({tenantId:z.string().uuid()}).parse(request.params);
  if(request.tenantAuth&&request.tenantAuth.id!==tenantId)return reply.code(403).send({error:"tenant key cannot access another tenant"});
  return {summary:ledger.summary(tenantId),entries:ledger.list(tenantId)};
});
app.post("/webhooks/stripe",async(request,reply)=>{
  try{
    const rawBody=(request as FastifyRequest & {rawBody?:Buffer}).rawBody;
    if(!rawBody)return reply.code(400).send({error:"raw webhook body unavailable"});
    const result=await processStripePaymentWebhook(db,tenants,rawBody,request.headers["stripe-signature"] as string|undefined);
    return reply.code(200).send(result);
  }catch(error){request.log.warn({error},"Stripe webhook rejected");return reply.code(400).send({error:error instanceof Error?error.message:"invalid webhook"});}
});
async function scheduledScan(){
  for(const tenant of tenants.list()){
    const record=tenants.get(tenant.id);
    if(!record?.credentials.stripeSecretKey)continue;
    try{
      const invoices=await fetchStripeOpenInvoices(record.credentials.stripeSecretKey);
      const drafts=buildRecoveryDrafts(invoices.filter(i=>i.dueDate&&i.customerEmail).map(i=>({
        tenantId:tenant.id,invoiceId:i.id,customerName:i.customerName||"Customer",recipientEmail:i.customerEmail!,
        amount:i.amountDue,currency:i.currency,dueDate:i.dueDate!,status:i.status==="open"?"open":"paid"
      })));
      for(const draft of drafts)ledger.createApproval(tenant.id,"invoice_recovery_draft",draft);
    }catch(error){app.log.warn({tenantId:tenant.id,error},"tenant Stripe invoice scan failed");}
  }
  try{const count=await awsExecutor.reconcileVerifiedSavings();if(count)app.log.info({count},"AWS resource savings verified from Cost Explorer");}
  catch(error){app.log.warn({error},"AWS savings reconciliation failed");}
}
const schedule=cron.schedule("*/15 * * * *",()=>{void scheduledScan();});
const shutdown=async()=>{schedule.stop();await app.close();db.close();};
process.once("SIGINT",()=>{void shutdown();});
process.once("SIGTERM",()=>{void shutdown();});
await app.listen({port:env.PORT,host:env.HOST});
app.log.info({host:env.HOST,port:env.PORT,executionMode:env.EXECUTION_MODE},"Vishn operations service listening");
void scheduledScan();
