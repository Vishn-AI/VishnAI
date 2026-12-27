import { createHash, randomUUID } from "node:crypto";

const clone = value => structuredClone(value);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const nowIso = () => new Date().toISOString();
const STATES = new Set(["awaiting_approval","approved","running","completed","failed","cancelled","paused"]);

function validateConfig(config = {}) {
  const seeds = Array.isArray(config.seeds) ? config.seeds : [11,29,47,83,101];
  const scenariosPerSeed = Number(config.scenariosPerSeed ?? 500);
  const maxTime = Number(config.maxTime ?? 8);
  if (!seeds.length || seeds.length > 10 || !seeds.every(Number.isSafeInteger)) throw new Error("seeds must contain 1..10 safe integers.");
  if (!Number.isInteger(scenariosPerSeed) || scenariosPerSeed < 20 || scenariosPerSeed > 2000) throw new Error("scenariosPerSeed must be between 20 and 2000 per seed.");
  if (!Number.isInteger(maxTime) || maxTime < 6 || maxTime > 30) throw new Error("maxTime must be between 6 and 30.");
  return { seeds: [...seeds], scenariosPerSeed, maxTime };
}

export class MemoryResearchJobBackend {
  constructor() { this.jobs = new Map(); this.runs = new Map(); }
  create(job) { if (this.jobs.has(job.id)) throw new Error("Duplicate research job."); this.jobs.set(job.id, clone(job)); return clone(job); }
  get(id) { return clone(this.jobs.get(id) || null); }
  list() { return [...this.jobs.values()].map(clone).sort((a,b)=>b.created_at.localeCompare(a.created_at)); }
  update(id, patch) { const job=this.jobs.get(id); if(!job) return null; Object.assign(job,clone(patch)); return clone(job); }
  claimNext(at) { const job=[...this.jobs.values()].filter(x=>x.status==="approved").sort((a,b)=>a.created_at.localeCompare(b.created_at))[0]; if(!job)return null; job.status="running";job.started_at=at;job.attempts+=1;job.updated_at=at;return clone(job); }
  saveRun(run) { if(this.runs.has(run.id)) throw new Error("Duplicate research run.");this.runs.set(run.id,clone(run));return clone(run); }
  recoverInterrupted(at) { for(const job of this.jobs.values()) if(job.status==="running") { const prior=[...this.runs.values()].find(run=>run.job_id===job.id&&run.created_at>=job.started_at); if(prior) { const used=Math.max(job.runs_used,1),done=used>=job.budget_runs; Object.assign(job,{status:done?"completed":"approved",runs_used:used,completed_at:done?at:null,updated_at:at,next_action:"Recovered persisted result after interrupted worker."}); } else Object.assign(job,{status:"approved",updated_at:at,next_action:"Recovered interrupted execution; safe to retry."}); } }
  getRun(id) { return clone(this.runs.get(id)||null); }
  listRuns(jobId) { return [...this.runs.values()].filter(x=>x.job_id===jobId).map(clone); }
}

export class ResearchJobSqlBackend {
  constructor(sql) {
    this.sql=sql;
    sql.exec("CREATE TABLE IF NOT EXISTS vishn_research_jobs (id TEXT PRIMARY KEY, question TEXT NOT NULL, scope TEXT NOT NULL, status TEXT NOT NULL, config_json TEXT NOT NULL, budget_runs INTEGER NOT NULL, runs_used INTEGER NOT NULL, attempts INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, approved_at TEXT, started_at TEXT, completed_at TEXT, last_error TEXT, next_action TEXT NOT NULL)");
    sql.exec("CREATE INDEX IF NOT EXISTS vishn_research_jobs_status_created ON vishn_research_jobs(status,created_at)");
    sql.exec("CREATE TABLE IF NOT EXISTS vishn_research_runs (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, config_json TEXT NOT NULL, config_sha256 TEXT NOT NULL, result_json TEXT NOT NULL, result_sha256 TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(job_id,config_sha256,created_at))");
  }
  row(r){return r?({...r,config:JSON.parse(r.config_json),budget_runs:r.budget_runs,runs_used:r.runs_used,attempts:r.attempts}):null;}
  create(j){this.sql.exec("INSERT INTO vishn_research_jobs (id,question,scope,status,config_json,budget_runs,runs_used,attempts,created_at,updated_at,next_action) VALUES (?,?,?,?,?,?,?,?,?,?,?)",j.id,j.question,j.scope,j.status,JSON.stringify(j.config),j.budget_runs,j.runs_used,j.attempts,j.created_at,j.updated_at,j.next_action);return j;}
  get(id){return this.row(this.sql.exec("SELECT * FROM vishn_research_jobs WHERE id=?",id).toArray()[0]);}
  list(){return this.sql.exec("SELECT * FROM vishn_research_jobs ORDER BY created_at DESC LIMIT 200").toArray().map(r=>this.row(r));}
  update(id,p){const current=this.get(id);if(!current)return null;const n={...current,...p};this.sql.exec("UPDATE vishn_research_jobs SET status=?,config_json=?,budget_runs=?,runs_used=?,attempts=?,updated_at=?,approved_at=?,started_at=?,completed_at=?,last_error=?,next_action=? WHERE id=?",n.status,JSON.stringify(n.config),n.budget_runs,n.runs_used,n.attempts,n.updated_at,n.approved_at||null,n.started_at||null,n.completed_at||null,n.last_error||null,n.next_action,id);return n;}
  claimNext(at){const job=this.sql.exec("SELECT * FROM vishn_research_jobs WHERE status='approved' AND runs_used<budget_runs ORDER BY created_at LIMIT 1").toArray()[0];if(!job)return null;const changed=this.sql.exec("UPDATE vishn_research_jobs SET status='running',started_at=?,updated_at=?,attempts=attempts+1 WHERE id=? AND status='approved'",at,at,job.id);if(changed.rowsWritten!==1)return null;return this.get(job.id);}
  saveRun(r){this.sql.exec("INSERT INTO vishn_research_runs (id,job_id,config_json,config_sha256,result_json,result_sha256,status,created_at) VALUES (?,?,?,?,?,?,?,?)",r.id,r.job_id,JSON.stringify(r.config),r.config_sha256,JSON.stringify(r.result),r.result_sha256,r.status,r.created_at);return r;}
  recoverInterrupted(at){const rows=this.sql.exec("SELECT id,runs_used,budget_runs,started_at FROM vishn_research_jobs WHERE status='running'").toArray();for(const row of rows){const prior=this.sql.exec("SELECT id FROM vishn_research_runs WHERE job_id=? AND created_at>=? ORDER BY created_at DESC LIMIT 1",row.id,row.started_at).toArray()[0];if(prior){const used=Math.max(row.runs_used,1),done=used>=row.budget_runs;this.sql.exec("UPDATE vishn_research_jobs SET status=?,runs_used=?,completed_at=?,updated_at=?,next_action=? WHERE id=? AND status='running'",done?"completed":"approved",used,done?at:null,at,"Recovered persisted result after interrupted worker.",row.id);}else this.sql.exec("UPDATE vishn_research_jobs SET status='approved',updated_at=?,next_action=? WHERE id=? AND status='running'",at,"Recovered interrupted execution; safe to retry.",row.id);}}
  getRun(id){const r=this.sql.exec("SELECT * FROM vishn_research_runs WHERE id=?",id).toArray()[0];return r?({...r,config:JSON.parse(r.config_json),result:JSON.parse(r.result_json)}):null;}
  listRuns(jobId){return this.sql.exec("SELECT * FROM vishn_research_runs WHERE job_id=? ORDER BY created_at",jobId).toArray().map(r=>({...r,config:JSON.parse(r.config_json),result:JSON.parse(r.result_json)}));}
}

export class PersistentResearchScheduler {
  constructor({backend,runner,clock=nowIso}){if(!backend||!runner)throw new Error("Research scheduler requires a persistent backend and registered runner.");this.backend=backend;this.runner=runner;this.clock=clock;}
  create({question,scope,config,budget_runs=1}) {
    if(typeof question!=="string"||!question.trim()||question.length>2000)throw new Error("A research question is required.");
    if(typeof scope!=="string"||!scope.trim()||scope.length>2000)throw new Error("An explicit research scope is required.");
    if(!Number.isInteger(budget_runs)||budget_runs<1||budget_runs>10)throw new Error("budget_runs must be between 1 and 10.");
    const at=this.clock(),job={id:"rjob_"+randomUUID(),question:question.trim(),scope:scope.trim(),status:"awaiting_approval",config:validateConfig(config),budget_runs,runs_used:0,attempts:0,created_at:at,updated_at:at,approved_at:null,started_at:null,completed_at:null,last_error:null,next_action:"Founder approval required."};
    return this.backend.create(job);
  }
  approve(id){const job=this.backend.get(id);if(!job)throw new Error("Research job not found.");if(job.status!=="awaiting_approval"&&job.status!=="paused")throw new Error("Only awaiting or paused jobs can be approved.");return this.backend.update(id,{status:"approved",approved_at:this.clock(),updated_at:this.clock(),next_action:"Scheduled execution."});}
  pause(id){const job=this.backend.get(id);if(!job)throw new Error("Research job not found.");if(!["approved","awaiting_approval"].includes(job.status))throw new Error("Only queued jobs can be paused.");return this.backend.update(id,{status:"paused",updated_at:this.clock(),next_action:"Paused by founder."});}
  resume(id){const job=this.backend.get(id);if(!job||job.status!=="paused")throw new Error("Only paused jobs can resume.");return this.backend.update(id,{status:"approved",updated_at:this.clock(),next_action:"Scheduled execution."});}
  cancel(id){const job=this.backend.get(id);if(!job)throw new Error("Research job not found.");if(["completed","failed","cancelled"].includes(job.status))throw new Error("Terminal research job cannot be cancelled.");return this.backend.update(id,{status:"cancelled",updated_at:this.clock(),next_action:"Cancelled by founder."});}
  list(){return this.backend.list();}
  runs(id){return this.backend.listRuns(id);}
  async tick(){
    this.backend.recoverInterrupted?.(this.clock());
    const job=this.backend.claimNext(this.clock());if(!job)return {status:"idle",message:"No approved research job is eligible."};
    try{
      const result=await this.runner(job.config);
      const configSha=digest(job.config),resultSha=digest(result.metrics);
      const run={id:"rrun_"+randomUUID(),job_id:job.id,config:job.config,config_sha256:configSha,result,result_sha256:resultSha,status:"completed",created_at:this.clock()};
      this.backend.saveRun(run);
      const used=job.runs_used+1,done=used>=job.budget_runs;
      const updated=this.backend.update(job.id,{status:done?"completed":"approved",runs_used:used,updated_at:this.clock(),completed_at:done?this.clock():null,last_error:null,next_action:done?"Budget exhausted; founder review required.":"Another approved repeat is queued."});
      return {status:"completed",job:updated,run};
    }catch(error){
      const updated=this.backend.update(job.id,{status:"failed",updated_at:this.clock(),last_error:String(error?.message||error).slice(0,500),next_action:"Inspect failure and explicitly resume or create a revised job."});
      return {status:"failed",job:updated};
    }
  }
  reproduce(runId){
    const prior=this.backend.getRun(runId);if(!prior)throw new Error("Research run not found.");
    return this.runner(prior.config).then(result=>({run_id:runId,original_result_sha256:prior.result_sha256,reproduced_result_sha256:digest(result.metrics),metrics_match:digest(result.metrics)===prior.result_sha256,original_metrics:prior.result.metrics,reproduced_metrics:result.metrics}));
  }
}
