import { createHash, randomUUID } from "node:crypto";

const clone = value => structuredClone(value);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const nowIso = () => new Date().toISOString();
const STATES = new Set(["awaiting_approval","approved","running","completed","failed","cancelled","paused"]);

function validateConfig(config = {}) {
  const seeds = Array.isArray(config.seeds) ? config.seeds : [11,29,47,83,101];
  const scenariosPerSeed = Number(config.scenariosPerSeed ?? 500);
  const maxTime = Number(config.maxTime ?? 8);
  const experimentId = String(config.experiment_id || "VISHN-R001");
  if (experimentId !== "VISHN-R001") throw new Error("Only the registered VISHN-R001 experiment is executable.");
  if (!seeds.length || seeds.length > 5 || !seeds.every(seed => Number.isSafeInteger(seed) && seed >= 0)) throw new Error("seeds must contain 1..5 non-negative safe integers.");
  if (!Number.isInteger(scenariosPerSeed) || scenariosPerSeed < 5 || scenariosPerSeed > 1000 || seeds.length * scenariosPerSeed > 5000) throw new Error("R001 scenario budget must be 5..1000 per seed and at most 5000 total.");
  if (!Number.isInteger(maxTime) || maxTime < 6 || maxTime > 30) throw new Error("maxTime must be between 6 and 30.");
  const genesis = config.genesis && typeof config.genesis === "object" ? {
    objective_id: String(config.genesis.objective_id || ""),
    hypothesis_id: String(config.genesis.hypothesis_id || ""),
    experiment_id: String(config.genesis.experiment_id || "")
  } : null;
  if (genesis && Object.values(genesis).some(value => !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{1,99}$/.test(value))) throw new Error("Invalid Genesis record references.");
  const followupOf = config.followup_of ? String(config.followup_of).slice(0, 120) : null;
  const authorization = config.authorization && typeof config.authorization === "object" ? {
    principal: String(config.authorization.principal || "").slice(0, 100),
    scope: String(config.authorization.scope || "").slice(0, 120),
    granted_at: String(config.authorization.granted_at || "").slice(0, 80)
  } : null;
  return { seeds: [...seeds], scenariosPerSeed, maxTime, experiment_id: experimentId, ...(genesis ? { genesis } : {}), ...(followupOf ? { followup_of: followupOf } : {}), ...(authorization ? { authorization } : {}) };
}

export class MemoryResearchJobBackend {
  constructor() { this.jobs = new Map(); this.runs = new Map(); }
  create(job) { if (this.jobs.has(job.id)) throw new Error("Duplicate research job."); this.jobs.set(job.id, clone(job)); return clone(job); }
  get(id) { return clone(this.jobs.get(id) || null); }
  list() { return [...this.jobs.values()].map(clone).sort((a,b)=>b.created_at.localeCompare(a.created_at)); }
  update(id, patch) { const job=this.jobs.get(id); if(!job) return null; Object.assign(job,clone(patch)); return clone(job); }
  claimNext(at) { const job=[...this.jobs.values()].filter(x=>x.status==="approved").sort((a,b)=>a.created_at.localeCompare(b.created_at))[0]; if(!job)return null; job.status="running";job.started_at=at;job.attempts+=1;job.updated_at=at;return clone(job); }
  saveRun(run) { if(this.runs.has(run.id)) throw new Error("Duplicate research run.");this.runs.set(run.id,clone(run));return clone(run); }
  recoverInterrupted(at,staleBefore=at,maxInterruptedAttempts=3) {
    for(const job of this.jobs.values()) if(job.status==="running") {
      const prior=[...this.runs.values()].find(run=>run.job_id===job.id&&run.created_at>=job.started_at);
      if(prior) {
        const used=job.runs_used+1,done=used>=job.budget_runs,failed=prior.status==="failed";
        Object.assign(job,{status:failed?"failed":done?"completed":"approved",runs_used:used,completed_at:done||failed?at:null,updated_at:at,next_action:failed?"Recovered preserved failed artifact; inspect before any new authorisation.":"Recovered persisted experiment artifact after interrupted worker."});
      } else if(!job.started_at || job.started_at<=staleBefore) {
        if(job.attempts>=maxInterruptedAttempts) {
          Object.assign(job,{status:"failed",completed_at:at,updated_at:at,last_error:"Interrupted execution exceeded the automatic retry limit without producing a run artifact.",next_action:"Automatic retries stopped. Inspect the execution environment and require fresh founder approval before creating another run."});
        } else {
          Object.assign(job,{status:"approved",updated_at:at,next_action:"Recovered stale interrupted execution after its lease expired; retry under the existing approval and budget."});
        }
      }
    }
  }
  getRun(id) { return clone(this.runs.get(id)||null); }
  listRuns(jobId) { return [...this.runs.values()].filter(x=>x.job_id===jobId).map(clone); }
  countRunsSince(since) { return [...this.runs.values()].filter(run => run.created_at >= since).length; }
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
  saveRun(r){const artifact={schema:"vishn.research-artifact/1",result:r.result,verification:r.verification||null,execution_profile:r.execution_profile||null};this.sql.exec("INSERT INTO vishn_research_runs (id,job_id,config_json,config_sha256,result_json,result_sha256,status,created_at) VALUES (?,?,?,?,?,?,?,?)",r.id,r.job_id,JSON.stringify(r.config),r.config_sha256,JSON.stringify(artifact),r.result_sha256,r.status,r.created_at);return r;}
  recoverInterrupted(at,staleBefore=at,maxInterruptedAttempts=3){const rows=this.sql.exec("SELECT id,runs_used,budget_runs,attempts,started_at FROM vishn_research_jobs WHERE status='running'").toArray();for(const row of rows){const prior=this.sql.exec("SELECT id,status FROM vishn_research_runs WHERE job_id=? AND created_at>=? ORDER BY created_at DESC LIMIT 1",row.id,row.started_at).toArray()[0];if(prior){const used=row.runs_used+1,done=used>=row.budget_runs,failed=prior.status==="failed";this.sql.exec("UPDATE vishn_research_jobs SET status=?,runs_used=?,completed_at=?,updated_at=?,next_action=? WHERE id=? AND status='running'",failed?"failed":done?"completed":"approved",used,done||failed?at:null,at,failed?"Recovered preserved failed artifact; inspect before any new authorisation.":"Recovered persisted experiment artifact after interrupted worker.",row.id);}else if(!row.started_at||row.started_at<=staleBefore){if(row.attempts>=maxInterruptedAttempts)this.sql.exec("UPDATE vishn_research_jobs SET status='failed',completed_at=?,updated_at=?,last_error=?,next_action=? WHERE id=? AND status='running'",at,at,"Interrupted execution exceeded the automatic retry limit without producing a run artifact.","Automatic retries stopped. Inspect the execution environment and require fresh founder approval before creating another run.",row.id);else this.sql.exec("UPDATE vishn_research_jobs SET status='approved',updated_at=?,next_action=? WHERE id=? AND status='running'",at,"Recovered stale interrupted execution after its lease expired; retry under the existing approval and budget.",row.id);}}}
  runRow(r) {
    if (!r) return null;
    const stored = JSON.parse(r.result_json);
    const artifact = stored && stored.schema === "vishn.research-artifact/1"
      ? stored
      : { result: stored, verification: null, execution_profile: null };
    return { ...r, config: JSON.parse(r.config_json), result: artifact.result, verification: artifact.verification, execution_profile: artifact.execution_profile };
  }
  getRun(id){return this.runRow(this.sql.exec("SELECT * FROM vishn_research_runs WHERE id=?",id).toArray()[0]);}
  listRuns(jobId){return this.sql.exec("SELECT * FROM vishn_research_runs WHERE job_id=? ORDER BY created_at",jobId).toArray().map(r=>this.runRow(r));}
  countRunsSince(since){return Number(this.sql.exec("SELECT COUNT(*) AS count FROM vishn_research_runs WHERE created_at>=?",since).toArray()[0]?.count||0);}
}

export class PersistentResearchScheduler {
  constructor({backend,runner,evaluator=async()=>({verified:false,evaluator:"none",reason:"independent_evaluator_not_configured"}),clock=nowIso,maxDailyRuns=3,leaseTimeoutMs=120000,maxInterruptedAttempts=3}) {
    if(!backend||!runner||typeof evaluator!=="function") throw new Error("Research scheduler requires a persistent backend, registered runner and evaluator.");
    if(!Number.isInteger(maxDailyRuns)||maxDailyRuns<1||maxDailyRuns>10) throw new Error("maxDailyRuns must be between 1 and 10.");
    if(!Number.isInteger(leaseTimeoutMs)||leaseTimeoutMs<30000||leaseTimeoutMs>900000) throw new Error("leaseTimeoutMs must be between 30 seconds and 15 minutes.");
    if(!Number.isInteger(maxInterruptedAttempts)||maxInterruptedAttempts<1||maxInterruptedAttempts>10) throw new Error("maxInterruptedAttempts must be between 1 and 10.");
    this.backend=backend;this.runner=runner;this.evaluator=evaluator;this.clock=clock;this.maxDailyRuns=maxDailyRuns;this.leaseTimeoutMs=leaseTimeoutMs;this.maxInterruptedAttempts=maxInterruptedAttempts;
  }
  create({question,scope,config,budget_runs=1}) {
    if(typeof question!=="string"||!question.trim()||question.length>2000)throw new Error("A research question is required.");
    if(typeof scope!=="string"||!scope.trim()||scope.length>2000)throw new Error("An explicit research scope is required.");
    if(!Number.isInteger(budget_runs)||budget_runs<1||budget_runs>10)throw new Error("budget_runs must be between 1 and 10.");
    const at=this.clock(),job={id:"rjob_"+randomUUID(),question:question.trim(),scope:scope.trim(),status:"awaiting_approval",config:validateConfig(config),budget_runs,runs_used:0,attempts:0,created_at:at,updated_at:at,approved_at:null,started_at:null,completed_at:null,last_error:null,next_action:"Founder approval required."};
    return this.backend.create(job);
  }
  approve(id,principal="authenticated_founder",scope="one_registered_r001_run") {
    const job=this.backend.get(id);if(!job)throw new Error("Research job not found.");
    if(job.status!=="awaiting_approval"&&job.status!=="paused")throw new Error("Only awaiting or paused jobs can be approved.");
    const at=this.clock();
    const authorization={principal:String(principal).slice(0,100),scope:String(scope).slice(0,120),granted_at:at};
    return this.backend.update(id,{status:"approved",config:{...job.config,authorization},approved_at:at,updated_at:at,next_action:"Authorized registered experiment queued for bounded remote execution."});
  }
  pause(id){const job=this.backend.get(id);if(!job)throw new Error("Research job not found.");if(!["approved","awaiting_approval"].includes(job.status))throw new Error("Only queued jobs can be paused.");return this.backend.update(id,{status:"paused",updated_at:this.clock(),next_action:"Paused by founder."});}
  resume(id){const job=this.backend.get(id);if(!job||job.status!=="paused")throw new Error("Only paused jobs can resume.");return this.backend.update(id,{status:"approved",updated_at:this.clock(),next_action:"Scheduled execution."});}
  cancel(id){const job=this.backend.get(id);if(!job)throw new Error("Research job not found.");if(["completed","failed","cancelled"].includes(job.status))throw new Error("Terminal research job cannot be cancelled.");return this.backend.update(id,{status:"cancelled",updated_at:this.clock(),next_action:"Cancelled by founder."});}
  list(){return this.backend.list();}
  runs(id){return this.backend.listRuns(id);}
  async tick(){
    const now=this.clock();
    const staleBefore=new Date(Date.parse(now)-this.leaseTimeoutMs).toISOString();
    this.backend.recoverInterrupted?.(now,staleBefore,this.maxInterruptedAttempts);
    const since=new Date(Date.parse(now)-24*60*60*1000).toISOString();
    const usedToday=this.backend.countRunsSince?.(since)??0;
    if(usedToday>=this.maxDailyRuns) return {status:"budget_exhausted",runs_in_last_24h:usedToday,max_daily_runs:this.maxDailyRuns,next_action:"Wait for the rolling 24-hour research budget window to reopen."};
    const job=this.backend.claimNext(now);
    if(!job)return {status:"idle",message:"No approved research job is eligible."};
    let stage="authorization";
    let executionProfile=null;
    try{
      if(!job.config?.authorization?.principal || !job.config?.authorization?.scope) {
        const updated=this.backend.update(job.id,{status:"failed",updated_at:this.clock(),last_error:"Missing persisted founder authorization.",next_action:"Create a new approval record before execution."});
        return {status:"blocked",job:updated,reason:"missing_founder_authorization"};
      }
      executionProfile={mode:"registered_pure_worker_experiment",experiment_id:job.config.experiment_id||"VISHN-R001",arbitrary_code:false,filesystem_access:false,network_access:false,external_side_effects:false,max_scenarios:Math.min(5000,(job.config.seeds?.length||1)*(job.config.scenariosPerSeed||1)),authorization:job.config.authorization};
      this.backend.update(job.id,{updated_at:this.clock(),next_action:"Executing registered benchmark; no result is accepted until independent evaluation completes."});
      stage="registered_benchmark";
      const result=await this.runner(job.config);
      this.backend.update(job.id,{updated_at:this.clock(),next_action:"Benchmark returned; independently recomputing every registered metric."});
      stage="independent_evaluation";
      let verification;
      try { verification=await this.evaluator({config:job.config,result,job}); }
      catch(error) { verification={verified:false,evaluator:"VISHN-evaluator-error",reason:"evaluator_failed",error:String(error?.message||error).slice(0,300)}; }
      const verified=verification?.verified===true;
      this.backend.update(job.id,{updated_at:this.clock(),next_action:"Independent evaluation finished; persisting the complete result and verification artifact."});
      stage="artifact_persistence";
      const artifact={result,verification,execution_profile:executionProfile};
      const configSha=digest(job.config),resultSha=digest(artifact);
      const run={id:"rrun_"+randomUUID(),job_id:job.id,config:job.config,config_sha256:configSha,result,result_sha256:resultSha,verification,execution_profile:executionProfile,status:verified?"completed":"inconclusive",created_at:this.clock()};
      this.backend.saveRun(run);
      this.backend.update(job.id,{updated_at:this.clock(),next_action:"Verified result artifact persisted; finalising the persistent objective record."});
      stage="job_finalization";
      const used=job.runs_used+1,done=used>=job.budget_runs;
      const updated=this.backend.update(job.id,{status:done?"completed":"approved",runs_used:used,updated_at:this.clock(),completed_at:done?this.clock():null,last_error:null,next_action:verified?(done?"Independently verified execution; next bounded investigation may be queued.":"Another authorised repeat remains."):"Execution completed but independent evaluation did not verify the artifact; no learning claim is permitted."});
      return {status:"completed",verified,job:updated,run};
    }catch(error){
      const failure={error:String(error?.message||error).slice(0,500),stage:"registered_experiment_execution",last_stage:stage};
      const failedAt=this.clock();
      const profile=executionProfile||{mode:"registered_pure_worker_experiment",arbitrary_code:false,filesystem_access:false,network_access:false,external_side_effects:false};
      const artifact={result:failure,verification:{verified:false,evaluator:"not_run",reason:"experiment_execution_failed"},execution_profile:profile};
      const run={id:"rrun_"+randomUUID(),job_id:job.id,config:job.config,config_sha256:digest(job.config),result:failure,result_sha256:digest(artifact),verification:artifact.verification,execution_profile:profile,status:"failed",created_at:failedAt};
      try { this.backend.saveRun(run); } catch {}
      const updated=this.backend.update(job.id,{status:"failed",runs_used:job.runs_used+1,updated_at:failedAt,completed_at:failedAt,last_error:failure.error,next_action:"Failure at stage "+stage+". Failure artifact preserved where storage permitted; inspect before explicitly authorising another attempt."});
      return {status:"failed",job:updated,run};
    }
  }
  async reproduce(runId){
    const prior=this.backend.getRun(runId);if(!prior)throw new Error("Research run not found.");
    const result=await this.runner(prior.config);
    const verification=await this.evaluator({config:prior.config,result});
    const reproducedHash=digest({result,verification,execution_profile:prior.execution_profile});
    return {run_id:runId,original_result_sha256:prior.result_sha256,reproduced_result_sha256:reproducedHash,metrics_match:digest(result)===digest(prior.result),independent_verification:verification,original_metrics:prior.result?.metrics,reproduced_metrics:result.metrics};
  }
}
