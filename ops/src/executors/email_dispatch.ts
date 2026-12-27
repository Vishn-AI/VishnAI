import Database from "better-sqlite3";
import Stripe from "stripe";
import { Guardrails } from "../../guardrails.js";
import { Ledger } from "../../ledger.js";
import { Tenants } from "../tenants.js";

type ApprovedDraft={tenantId:string;invoiceId:string;recipientEmail:string;subject:string;body:string;amount:number;currency:string};
type Approval={id:string;tenant_id:string;kind:string;payload_json:string;status:string};
function currencyMinorUnits(currency:string):number{
  const code=currency.toUpperCase();
  if(["BIF","CLP","DJF","GNF","ISK","JPY","KMF","KRW","PYG","RWF","UGX","VND","VUV","XAF","XOF","XPF"].includes(code))return 1;
  if(["BHD","IQD","JOD","KWD","LYD","OMR","TND"].includes(code))return 1000;
  return 100;
}

export class EmailDispatchExecutor{
  constructor(private readonly db:Database.Database,private readonly tenants:Tenants,
    private readonly guardrails:Guardrails,private readonly ledger:Ledger){}
  async dispatch(approvalId:string,actor:string):Promise<Record<string,unknown>>{
    const approval=this.db.prepare("SELECT id,tenant_id,kind,payload_json,status FROM approval_queue WHERE id=?")
      .get(approvalId) as Approval|undefined;
    if(!approval||approval.status!=="approved"||approval.kind!=="invoice_recovery_draft")
      throw new Error("A matching approved invoice_recovery_draft is required.");
    const draft=JSON.parse(approval.payload_json) as ApprovedDraft;
    if(draft.tenantId!==approval.tenant_id||!draft.invoiceId||!Number.isFinite(draft.amount)||draft.amount<=0||
      !/^[A-Z]{3}$/i.test(draft.currency)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.recipientEmail))
      throw new Error("Approved invoice payload failed validation.");
    const decision=this.guardrails.evaluate({tenantId:approval.tenant_id,action:"invoice_email",
      amountUsd:draft.amount,recipient:draft.recipientEmail,approvedBy:actor,dryRun:false});
    if(!decision.allowed) throw new Error("Email dispatch policy denied this recipient: "+decision.reason);
    this.db.exec(`CREATE TABLE IF NOT EXISTS invoice_dispatches(
      approval_id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,invoice_id TEXT NOT NULL,
      payment_link TEXT,status TEXT NOT NULL,created_at TEXT NOT NULL,dispatched_at TEXT,
      UNIQUE(tenant_id,invoice_id)
    )`);
    const existing=this.db.prepare("SELECT payment_link,status FROM invoice_dispatches WHERE approval_id=?")
      .get(approvalId) as {payment_link:string|null;status:string}|undefined;
    if(existing?.status==="sent") return {status:"already_sent",paymentLink:existing.payment_link};
    if(existing?.status==="sending") throw new Error("Dispatch is already in progress; reconcile before retrying.");
    const tenant=this.tenants.get(approval.tenant_id);
    if(!tenant?.credentials.stripeSecretKey||!tenant.credentials.fromEmail)
      throw new Error("Tenant must configure its own Stripe secret key and verified sender address.");
    if(!tenant.credentials.resendApiKey&&!tenant.credentials.smtp)
      throw new Error("Tenant must configure Resend or SMTP delivery credentials.");
    const stripe=new Stripe(tenant.credentials.stripeSecretKey);
    const currency=draft.currency.toLowerCase();
    const amountMinor=Math.round(draft.amount*currencyMinorUnits(currency));
    if(amountMinor<1) throw new Error("Invoice amount is below the supported payment-link minimum.");
    this.db.prepare("INSERT INTO invoice_dispatches(approval_id,tenant_id,invoice_id,status,created_at) VALUES(?,?,?,?,?) ON CONFLICT(approval_id) DO UPDATE SET status='sending'")
      .run(approvalId,approval.tenant_id,draft.invoiceId,"sending",new Date().toISOString());
    try{
      const product=await stripe.products.create({name:"Invoice "+draft.invoiceId,
        metadata:{tenantId:approval.tenant_id,invoiceId:draft.invoiceId}},
        {idempotencyKey:"vishn-product-"+approvalId});
      const price=await stripe.prices.create({product:product.id,currency,unit_amount:amountMinor,
        metadata:{tenantId:approval.tenant_id,invoiceId:draft.invoiceId}},
        {idempotencyKey:"vishn-price-"+approvalId});
      const link=await stripe.paymentLinks.create({
        line_items:[{price:price.id,quantity:1}],
        metadata:{tenantId:approval.tenant_id,invoiceId:draft.invoiceId,approvalId},
        payment_intent_data:{metadata:{tenantId:approval.tenant_id,invoiceId:draft.invoiceId,approvalId}},
        customer_creation:"always"
      },{idempotencyKey:"vishn-payment-link-"+approvalId});
      this.db.prepare("UPDATE invoice_dispatches SET payment_link=? WHERE approval_id=?").run(link.url,approvalId);
      const htmlBody=(draft.body||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
        .replace(/\n/g,"<br>");
      const html=htmlBody+"<br><br><a href=\""+link.url+"\">Pay invoice securely</a>";
      if(tenant.credentials.resendApiKey){
        const response=await fetch("https://api.resend.com/emails",{method:"POST",
          headers:{"Authorization":"Bearer "+tenant.credentials.resendApiKey,"Content-Type":"application/json"},
          body:JSON.stringify({from:tenant.credentials.fromEmail,to:[draft.recipientEmail],
            subject:draft.subject,text:(draft.body||"")+"\n\nPayment link: "+link.url,html})});
        if(!response.ok) throw new Error("Resend rejected dispatch: "+response.status+" "+(await response.text()).slice(0,400));
      }else if(tenant.credentials.smtp){
        const nodemailer=await import("nodemailer");
        const smtp=tenant.credentials.smtp;
        const transport=nodemailer.createTransport({host:smtp.host,port:smtp.port,secure:smtp.secure,
          auth:{user:smtp.username,pass:smtp.password},connectionTimeout:15000,greetingTimeout:15000,socketTimeout:20000});
        try{await transport.sendMail({from:tenant.credentials.fromEmail,to:draft.recipientEmail,
          subject:draft.subject,text:(draft.body||"")+"\n\nPayment link: "+link.url,html});}
        finally{transport.close();}
      }
      this.db.prepare("UPDATE invoice_dispatches SET status='sent',dispatched_at=? WHERE approval_id=?")
        .run(new Date().toISOString(),approvalId);
      this.ledger.audit(approvalId,actor,"invoice_recovery_dispatched",JSON.stringify({invoiceId:draft.invoiceId,recipient:draft.recipientEmail,paymentLinkId:link.id}));
      return {status:"sent",invoiceId:draft.invoiceId,paymentLink:link.url,paymentLinkId:link.id,
        recoveredRevenue:"not_recorded_until_signed_payment_webhook"};
    }catch(error){
      this.db.prepare("UPDATE invoice_dispatches SET status='failed' WHERE approval_id=?").run(approvalId);
      this.ledger.audit(approvalId,actor,"invoice_dispatch_failed",String(error).slice(0,800));
      throw error;
    }
  }
}

export async function processStripePaymentWebhook(db:Database.Database,tenants:Tenants,
  rawBody:Buffer|string,signature:string|undefined):Promise<{accepted:boolean;recorded?:boolean}>{
  if(!signature) throw new Error("Stripe-Signature header is required.");
  let unverified:any;
  try{unverified=JSON.parse(Buffer.isBuffer(rawBody)?rawBody.toString("utf8"):rawBody);}catch{throw new Error("Invalid Stripe event JSON.");}
  const object=unverified?.data?.object??{};
  const tenantId=String(object.metadata?.tenantId??"");
  if(!tenantId) throw new Error("Payment event is missing tenant metadata.");
  const tenant=tenants.get(tenantId);
  if(!tenant?.credentials.stripeSecretKey||!tenant.credentials.stripeWebhookSecret)
    throw new Error("Tenant Stripe webhook credentials are not configured.");
  const stripe=new Stripe(tenant.credentials.stripeSecretKey);
  const event=stripe.webhooks.constructEvent(rawBody,signature,tenant.credentials.stripeWebhookSecret);
  if(event.type!=="checkout.session.completed"&&event.type!=="payment_intent.succeeded")
    return {accepted:true,recorded:false};
  const paidObject=event.data.object as Stripe.Checkout.Session|Stripe.PaymentIntent;
  const metadata=paidObject.metadata??{};
  if(metadata.tenantId!==tenantId||!metadata.invoiceId) throw new Error("Verified payment metadata is incomplete.");
  const paid=event.type==="checkout.session.completed"
    ? (paidObject as Stripe.Checkout.Session).payment_status==="paid"
    : true;
  if(!paid) return {accepted:true,recorded:false};
  const amount=(paidObject as Stripe.Checkout.Session).amount_total??(paidObject as Stripe.PaymentIntent).amount_received;
  const currency=paidObject.currency?.toUpperCase()??"USD";
  if(!amount||amount<=0) throw new Error("Verified payment amount is invalid.");
  // The ledger is denominated in USD. Do not mislabel non-USD receipts as USD
  // without an independently sourced settlement FX rate.
  if(currency!=="USD") return {accepted:true,recorded:false};
  db.exec("CREATE TABLE IF NOT EXISTS processed_stripe_events(event_id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,processed_at TEXT NOT NULL)");
  const inserted=db.prepare("INSERT OR IGNORE INTO processed_stripe_events(event_id,tenant_id,processed_at) VALUES(?,?,?)")
    .run(event.id,tenantId,new Date().toISOString());
  if(inserted.changes===0) return {accepted:true,recorded:false};
  try{
    const ledger=new Ledger(db,tenant.performanceFeePercent/100);
    const paymentRef=event.type==="checkout.session.completed"
      ? String((paidObject as Stripe.Checkout.Session).payment_intent??paidObject.id)
      : paidObject.id;
    const entry=ledger.record({tenantId,source:"receivables",sourceRef:"stripe-payment:"+paymentRef,
      amountUsd:amount/currencyMinorUnits(currency),evidence:{provider:"Stripe signed webhook",eventId:event.id,
        invoiceId:metadata.invoiceId,currency,paymentObjectId:paidObject.id},
      verifiedBy:"stripe-webhook-signature"});
    return {accepted:true,recorded:entry.inserted};
  }catch(error){
    db.prepare("DELETE FROM processed_stripe_events WHERE event_id=?").run(event.id);
    throw error;
  }
}
