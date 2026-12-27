import Database from "better-sqlite3";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const Credentials = z.object({
  aws: z.object({ accessKeyId:z.string().min(8), secretAccessKey:z.string().min(16), sessionToken:z.string().optional(), region:z.string().min(1).optional() }).optional(),
  stripeSecretKey: z.string().startsWith("sk_").optional(),
  stripeWebhookSecret: z.string().startsWith("whsec_").optional(),
  resendApiKey: z.string().min(10).optional(),
  fromEmail: z.string().email().optional(),
  smtp: z.object({ host:z.string().min(1), port:z.number().int().min(1).max(65535), secure:z.boolean(), username:z.string().min(1), password:z.string().min(1) }).optional()
}).strict();
export type TenantCredentials = z.infer<typeof Credentials>;
export type TenantRecord = { id:string; name:string; performanceFeePercent:number; createdAt:string; credentials:TenantCredentials };

const CreateTenant = z.object({
  name:z.string().trim().min(2).max(120),
  performanceFeePercent:z.number().finite().min(0).max(50).default(20),
  credentials:Credentials.default({})
});

export class Tenants {
  private readonly encryptionKey:Buffer;
  constructor(private readonly db:Database.Database, masterKey=process.env.TENANT_ENCRYPTION_KEY??"") {
    if(masterKey.length<32) throw new Error("TENANT_ENCRYPTION_KEY must contain at least 32 characters");
    this.encryptionKey=scryptSync(masterKey,"vishn-tenant-credential-encryption-v1",32);
    db.exec(`
      CREATE TABLE IF NOT EXISTS tenants(
        id TEXT PRIMARY KEY,name TEXT NOT NULL,api_key_hash TEXT NOT NULL UNIQUE,
        performance_fee_percent REAL NOT NULL CHECK(performance_fee_percent>=0 AND performance_fee_percent<=50),
        credentials_ciphertext TEXT NOT NULL,created_at TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS tenants_created_idx ON tenants(created_at);
    `);
  }

  private encrypt(value:TenantCredentials):string {
    const iv=randomBytes(12);
    const cipher=createCipheriv("aes-256-gcm",this.encryptionKey,iv);
    const encrypted=Buffer.concat([cipher.update(JSON.stringify(value),"utf8"),cipher.final()]);
    return [iv.toString("base64url"),cipher.getAuthTag().toString("base64url"),encrypted.toString("base64url")].join(".");
  }
  private decrypt(value:string):TenantCredentials {
    const [iv,tag,data]=value.split(".");
    if(!iv||!tag||!data) throw new Error("tenant credential ciphertext is malformed");
    const decipher=createDecipheriv("aes-256-gcm",this.encryptionKey,Buffer.from(iv,"base64url"));
    decipher.setAuthTag(Buffer.from(tag,"base64url"));
    return Credentials.parse(JSON.parse(Buffer.concat([decipher.update(Buffer.from(data,"base64url")),decipher.final()]).toString("utf8")));
  }
  create(raw:unknown):{tenant:{id:string;name:string;performanceFeePercent:number;createdAt:string};apiKey:string} {
    const input=CreateTenant.parse(raw);
    const id=randomUUID();
    const apiKey="vishn_"+randomBytes(32).toString("base64url");
    const createdAt=new Date().toISOString();
    const hash=createHash("sha256").update(apiKey).digest("hex");
    this.db.prepare("INSERT INTO tenants(id,name,api_key_hash,performance_fee_percent,credentials_ciphertext,created_at) VALUES(?,?,?,?,?,?)")
      .run(id,input.name,hash,input.performanceFeePercent,this.encrypt(input.credentials),createdAt);
    return {tenant:{id,name:input.name,performanceFeePercent:input.performanceFeePercent,createdAt},apiKey};
  }
  authenticate(apiKey:string):{id:string;name:string;performanceFeePercent:number}|null {
    if(!apiKey||apiKey.length>256) return null;
    const hash=createHash("sha256").update(apiKey).digest("hex");
    const row=this.db.prepare("SELECT id,name,api_key_hash,performance_fee_percent AS performanceFeePercent FROM tenants WHERE api_key_hash=? AND active=1")
      .get(hash) as {id:string;name:string;api_key_hash:string;performanceFeePercent:number}|undefined;
    if(!row) return null;
    const stored=Buffer.from(row.api_key_hash,"hex"), supplied=Buffer.from(hash,"hex");
    if(stored.length!==supplied.length||!timingSafeEqual(stored,supplied)) return null;
    return {id:row.id,name:row.name,performanceFeePercent:row.performanceFeePercent};
  }
  get(tenantId:string):TenantRecord|null {
    const row=this.db.prepare("SELECT id,name,performance_fee_percent AS performanceFeePercent,credentials_ciphertext,created_at AS createdAt FROM tenants WHERE id=? AND active=1")
      .get(tenantId) as {id:string;name:string;performanceFeePercent:number;credentials_ciphertext:string;createdAt:string}|undefined;
    if(!row)return null;
    return {id:row.id,name:row.name,performanceFeePercent:row.performanceFeePercent,createdAt:row.createdAt,credentials:this.decrypt(row.credentials_ciphertext)};
  }
  list():Array<{id:string;name:string;performanceFeePercent:number;createdAt:string}> {
    return this.db.prepare("SELECT id,name,performance_fee_percent AS performanceFeePercent,created_at AS createdAt FROM tenants WHERE active=1 ORDER BY created_at DESC")
      .all() as Array<{id:string;name:string;performanceFeePercent:number;createdAt:string}>;
  }
}
