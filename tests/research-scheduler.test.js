import test from "node:test";
import assert from "node:assert/strict";
import { MemoryResearchJobBackend, PersistentResearchScheduler } from "../engine/research-scheduler.js";

const runner=async config=>({experiment:"R001-test",design:config,metrics:[{policy:"baseline",score:0.5}]});
function setup(){let t=0;return new PersistentResearchScheduler({backend:new MemoryResearchJobBackend(),runner,evaluator:async()=>({verified:true,evaluator:"test-independent-v1"}),clock:()=>new Date(1700000000000+t++).toISOString()});}

test("research jobs require approval and survive backend reconstruction",async()=>{
 const scheduler=setup();const job=scheduler.create({question:"Does evidence gating reduce incorrect closure?",scope:"Synthetic R001 only.",budget_runs:1});
 assert.equal(job.status,"awaiting_approval");assert.equal((await scheduler.tick()).status,"idle");
 scheduler.approve(job.id);const result=await scheduler.tick();assert.equal(result.status,"completed");assert.equal(result.job.status,"completed");
 assert.equal(scheduler.runs(job.id).length,1);
});

test("pause, resume and cancellation enforce state transitions",()=>{
 const s=setup();const j=s.create({question:"Test queue state transitions",scope:"Bounded unit test."});
 s.pause(j.id);assert.equal(s.list()[0].status,"paused");s.resume(j.id);assert.equal(s.list()[0].status,"approved");s.cancel(j.id);assert.equal(s.list()[0].status,"cancelled");
});

test("reproduction uses the recorded configuration and detects metric equality",async()=>{
 const s=setup();const j=s.create({question:"Reproduce recorded R001 metrics",scope:"Deterministic test.",config:{seeds:[5],scenariosPerSeed:20,maxTime:8}});s.approve(j.id);
 const done=await s.tick();const replay=await s.reproduce(done.run.id);assert.equal(replay.metrics_match,true);
});

test("failed experiments are preserved and do not auto-retry",async()=>{
 const backend=new MemoryResearchJobBackend();const s=new PersistentResearchScheduler({backend,runner:async()=>{throw new Error("controlled failure");}});
 const j=s.create({question:"Preserve failed run",scope:"Failure-path test."});s.approve(j.id);
 const result=await s.tick();assert.equal(result.status,"failed");assert.equal(result.job.last_error,"controlled failure");assert.equal((await s.tick()).status,"idle");
});

test("interrupted jobs recover without rerunning an already persisted attempt",async()=>{
 const backend=new MemoryResearchJobBackend();let calls=0;
 const s=new PersistentResearchScheduler({backend,runner:async config=>{calls++;return runner(config);}});
 const j=s.create({question:"Recover a worker restart",scope:"Crash recovery test."});s.approve(j.id);
 backend.update(j.id,{status:"running",started_at:"2024-01-01T00:00:00.000Z"});
 backend.saveRun({id:"rrun_saved",job_id:j.id,config:j.config,config_sha256:"c",result:{metrics:[{score:1}]},result_sha256:"saved-hash",status:"completed",created_at:"2024-01-01T00:00:01.000Z"});
 const result=await s.tick();assert.equal(result.status,"idle");assert.equal(calls,0);assert.equal(s.list()[0].status,"completed");
});

test("recovery counts the interrupted repeat against the approved run budget",async()=>{
 const backend=new MemoryResearchJobBackend();const s=new PersistentResearchScheduler({backend,runner});
 const j=s.create({question:"Recover a second approved repeat",scope:"Budget accounting test.",budget_runs:2});
 backend.update(j.id,{status:"running",runs_used:1,started_at:"2024-01-01T00:00:00.000Z"});
 backend.saveRun({id:"rrun_repeat",job_id:j.id,config:j.config,config_sha256:"c",result:{metrics:[{score:1}]},result_sha256:"saved-hash",status:"completed",created_at:"2024-01-01T00:00:01.000Z"});
 await s.tick();assert.equal(s.list()[0].runs_used,2);assert.equal(s.list()[0].status,"completed");
});

test("scheduler requires persisted founder authorisation before execution", async () => {
 const backend=new MemoryResearchJobBackend();
 const scheduler=new PersistentResearchScheduler({backend,runner,evaluator:async()=>({verified:true})});
 const job=scheduler.create({question:"Test missing authorisation",scope:"Must fail closed."});
 backend.update(job.id,{status:"approved"});
 const result=await scheduler.tick();
 assert.equal(result.status,"blocked");
 assert.equal(result.reason,"missing_founder_authorization");
 assert.equal(backend.listRuns(job.id).length,0);
});

test("scheduler preserves unverified execution without declaring learning", async () => {
 const backend=new MemoryResearchJobBackend();
 const scheduler=new PersistentResearchScheduler({backend,runner,evaluator:async()=>({verified:false,reason:"metric_mismatch"})});
 const job=scheduler.create({question:"Test evaluator rejection",scope:"No claim without independent evaluation."});
 scheduler.approve(job.id);
 const result=await scheduler.tick();
 assert.equal(result.status,"completed");
 assert.equal(result.verified,false);
 assert.equal(result.run.status,"inconclusive");
 assert.equal(result.run.verification.reason,"metric_mismatch");
});

test("scheduler enforces a rolling daily execution budget", async () => {
 const backend=new MemoryResearchJobBackend();
 let t=0;
 const scheduler=new PersistentResearchScheduler({backend,runner,evaluator:async()=>({verified:true}),maxDailyRuns:1,clock:()=>new Date(1700000000000+t++).toISOString()});
 const first=scheduler.create({question:"First bounded run",scope:"Daily budget test."});
 const second=scheduler.create({question:"Second bounded run",scope:"Must wait."});
 scheduler.approve(first.id);
 scheduler.approve(second.id);
 assert.equal((await scheduler.tick()).status,"completed");
 const limited=await scheduler.tick();
 assert.equal(limited.status,"budget_exhausted");
 assert.equal(limited.runs_in_last_24h,1);
 assert.equal(backend.get(second.id).status,"approved");
});


test("repeated interrupted executions stop at the configured retry limit", async () => {
 const backend=new MemoryResearchJobBackend();
 let now=1700000000000;
 const scheduler=new PersistentResearchScheduler({
   backend,runner,evaluator:async()=>({verified:true}),
   clock:()=>new Date(now).toISOString(),leaseTimeoutMs:120000,maxInterruptedAttempts:3
 });
 const job=scheduler.create({question:"Stop an endlessly interrupted job",scope:"Retry-limit regression test."});
 scheduler.approve(job.id);
 backend.update(job.id,{status:"running",started_at:new Date(now-180000).toISOString(),attempts:3});
 const result=await scheduler.tick();
 const stopped=backend.get(job.id);
 assert.equal(result.status,"idle");
 assert.equal(stopped.status,"failed");
 assert.equal(stopped.attempts,3);
 assert.match(stopped.last_error,/automatic retry limit/);
 assert.match(stopped.next_action,/fresh founder approval/);
 assert.equal(backend.listRuns(job.id).length,0);
});

test("active execution is not recovered until its durable lease expires", async () => {
 let now=1700000000000;
 const backend=new MemoryResearchJobBackend();
 const scheduler=new PersistentResearchScheduler({
   backend,runner,evaluator:async()=>({verified:true}),
   clock:()=>new Date(now).toISOString(),leaseTimeoutMs:120000
 });
 const job=scheduler.create({question:"Protect active R001 execution",scope:"Concurrent scheduler calls must not reclaim a live lease."});
 scheduler.approve(job.id);
 backend.update(job.id,{status:"running",started_at:new Date(now).toISOString(),attempts:1});
 const early=await scheduler.tick();
 assert.equal(early.status,"idle");
 assert.equal(backend.get(job.id).status,"running");
 now+=180000;
 const recovered=await scheduler.tick();
 assert.equal(recovered.status,"completed");
 assert.equal(recovered.job.attempts,2);
});
