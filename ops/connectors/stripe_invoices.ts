import Stripe from "stripe";
export type StripeInvoiceRow={id:string;customerId:string;customerEmail:string|null;customerName:string|null;amountDue:number;currency:string;dueDate:string|null;status:string};
export function normalizeStripeInvoice(invoice:Stripe.Invoice):StripeInvoiceRow {
  return {
    id:invoice.id,
    customerId:typeof invoice.customer==="string"?invoice.customer:invoice.customer?.id??"",
    customerEmail:invoice.customer_email??null,customerName:invoice.customer_name??null,
    amountDue:invoice.amount_due/100,currency:invoice.currency.toUpperCase(),
    dueDate:invoice.due_date?new Date(invoice.due_date*1000).toISOString():null,
    status:invoice.status??"unknown"
  };
}
export async function fetchStripeOpenInvoices(secretKey:string):Promise<StripeInvoiceRow[]> {
  if(!secretKey)throw new Error("STRIPE_SECRET_KEY is required");
  const stripe=new Stripe(secretKey);
  const invoices=await stripe.invoices.list({status:"open",limit:100});
  return invoices.data.map(normalizeStripeInvoice);
}
