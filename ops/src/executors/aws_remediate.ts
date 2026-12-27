import Database from "better-sqlite3";
import { CloudWatchClient, GetMetricStatisticsCommand } from "@aws-sdk/client-cloudwatch";
import { CostExplorerClient, GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { DeleteVolumeCommand, DescribeInstancesCommand, DescribeVolumesCommand, EC2Client, StopInstancesCommand } from "@aws-sdk/client-ec2";
import { Guardrails } from "../../guardrails.js";
import { Ledger } from "../../ledger.js";
import { Tenants } from "../tenants.js";

type ApprovalRow={id:string;tenant_id:string;kind:string;payload_json:string;status:string};
type RemediationPayload={tenantId:string;resourceType:"ebs_volume"|"ec2_instance";resourceId:string;region?:string;confirmDestructive?:boolean;estimatedMonthlySavingsUsd?:number};
const MODE=process.env.EXECUTION_MODE==="live"?"live":"dry_run";

function awsConfig(region:string,credentials?:{accessKeyId:string;secretAccessKey:string;sessionToken?:string}){
  return {region,...(credentials?{credentials}: {})};
}
function approval(db:Database.Database,id:string):ApprovalRow{
  const row=db.prepare("SELECT id,tenant_id,kind,payload_json,status FROM approval_queue WHERE id=?").get(id) as ApprovalRow|undefined;
  if(!row||row.status!=="approved"||row.kind!=="cloud_remediation") throw new Error("A matching approved cloud_remediation request is required.");
  return row;
}
function tenantTag(tags:Array<{Key?:string;Value?:string}>|undefined,tenantId:string):boolean{
  return Boolean(tags?.some(tag=>tag.Key==="VishnTenantId"&&tag.Value===tenantId));
}
function dates(days:number):{start:string;end:string}{
  const end=new Date(); end.setUTCHours(0,0,0,0);
  const start=new Date(end); start.setUTCDate(start.getUTCDate()-days);
  return {start:start.toISOString().slice(0,10),end:end.toISOString().slice(0,10)};
}

export class AwsRemediationExecutor{
  constructor(private readonly db:Database.Database,private readonly tenants:Tenants,
    private readonly guardrails:Guardrails,private readonly ledger:Ledger){}
  async execute(approvalId:string,actor:string):Promise<Record<string,unknown>>{
    const row=approval(this.db,approvalId);
    const payload=JSON.parse(row.payload_json) as RemediationPayload;
    if(payload.tenantId!==row.tenant_id||!payload.resourceId||!payload.confirmDestructive)
      throw new Error("Approval must bind the tenant, exact resource ID, and explicit destructive-action confirmation.");
    const policy=this.guardrails.evaluate({tenantId:row.tenant_id,action:"cloud_remediation",
      resourceId:payload.resourceId,monthlySavingsUsd:Number(payload.estimatedMonthlySavingsUsd??0),
      approvedBy:actor,dryRun:false});
    if(!policy.allowed) throw new Error("Cloud remediation policy denied this resource: "+policy.reason);
    this.db.exec("CREATE TABLE IF NOT EXISTS executor_runs(approval_id TEXT PRIMARY KEY,tenant_id TEXT NOT NULL,kind TEXT NOT NULL,resource_id TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT NOT NULL,completed_at TEXT,result_json TEXT)");
    const prior=this.db.prepare("SELECT status,result_json FROM executor_runs WHERE approval_id=?").get(approvalId) as {status:string;result_json:string|null}|undefined;
    if(prior?.status==="completed"||prior?.status==="dry_run") return JSON.parse(prior.result_json??"{}");
    if(prior) throw new Error("This approval already has an execution intent. Reconcile its state before retrying.");
    this.db.prepare("INSERT INTO executor_runs(approval_id,tenant_id,kind,resource_id,status,created_at) VALUES(?,?,?,?,?,?)")
      .run(approvalId,row.tenant_id,payload.resourceType,payload.resourceId,"executing",new Date().toISOString());
    const tenant=this.tenants.get(row.tenant_id);
    if(!tenant) throw new Error("Tenant is inactive or does not exist.");
    if(MODE==="live"&&!tenant.credentials.aws) throw new Error("Live remediation requires tenant-scoped AWS credentials; shared host credentials are not accepted.");
    const region=payload.region??tenant.credentials.aws?.region??process.env.AWS_REGION??"us-east-1";
    const aws=awsConfig(region,tenant.credentials.aws);
    let result:Record<string,unknown>;
    if(MODE==="dry_run"){
      result={mode:MODE,approvalId,tenantId:row.tenant_id,resourceType:payload.resourceType,resourceId:payload.resourceId,
        action:"would_execute_after_all_checks",estimatedMonthlySavingsUsd:payload.estimatedMonthlySavingsUsd??null,
        savingsLedger:"not_written_estimate_is_not_realized_savings"};
      this.db.prepare("UPDATE executor_runs SET status='dry_run',completed_at=?,result_json=? WHERE approval_id=?")
        .run(new Date().toISOString(),JSON.stringify(result),approvalId);
      this.ledger.audit(approvalId,actor,"aws_dry_run",JSON.stringify(result));
      return result;
    }
    if(payload.resourceType==="ebs_volume"){
      const ec2=new EC2Client(aws);
      const response=await ec2.send(new DescribeVolumesCommand({VolumeIds:[payload.resourceId]}));
      const volume=response.Volumes?.find(v=>v.VolumeId===payload.resourceId);
      if(!volume||volume.State!=="available"||(volume.Attachments??[]).length!==0||!tenantTag(volume.Tags,row.tenant_id))
        throw new Error("EBS volume must be available, unattached, and tagged with the exact tenant ID.");
      await ec2.send(new DeleteVolumeCommand({VolumeId:payload.resourceId}));
      result={mode:MODE,approvalId,tenantId:row.tenant_id,resourceType:payload.resourceType,resourceId:payload.resourceId,
        action:"delete_volume_requested",awsStateVerified:"available_unattached_tenant_tagged",
        savingsLedger:"pending_independent_30_day_cost_explorer_verification"};
    }else if(payload.resourceType==="ec2_instance"){
      const ec2=new EC2Client(aws),cloudwatch=new CloudWatchClient(aws);
      const response=await ec2.send(new DescribeInstancesCommand({InstanceIds:[payload.resourceId]}));
      const instance=response.Reservations?.flatMap(r=>r.Instances??[]).find(i=>i.InstanceId===payload.resourceId);
      if(!instance||instance.State?.Name!=="running"||!tenantTag(instance.Tags,row.tenant_id)||
        instance.Tags?.some(t=>t.Key==="VishnDoNotStop"&&t.Value==="true"))
        throw new Error("Instance must be running, tenant-tagged, and not protected from stopping.");
      const period=dates(7);
      const stats=await cloudwatch.send(new GetMetricStatisticsCommand({Namespace:"AWS/EC2",MetricName:"CPUUtilization",
        Dimensions:[{Name:"InstanceId",Value:payload.resourceId}],StartTime:new Date(period.start+"T00:00:00Z"),
        EndTime:new Date(period.end+"T00:00:00Z"),Period:86400,Statistics:["Average","Maximum"]}));
      const points=stats.Datapoints??[];
      if(points.length<6||points.some(p=>p.Average===undefined||p.Average>5||p.Maximum===undefined||p.Maximum>15))
        throw new Error("Instance is not verified idle: require at least six daily CPU samples, average <=5%, maximum <=15%.");
      await ec2.send(new StopInstancesCommand({InstanceIds:[payload.resourceId],Hibernate:false}));
      result={mode:MODE,approvalId,tenantId:row.tenant_id,resourceType:payload.resourceType,resourceId:payload.resourceId,
        action:"stop_instance_requested",awsStateVerified:"running_tenant_tagged_and_seven_day_low_cpu",
        datapoints:points.length,savingsLedger:"pending_independent_30_day_cost_explorer_verification"};
    }else throw new Error("Unsupported remediation resource type.");
    this.db.prepare("UPDATE executor_runs SET status='completed',completed_at=?,result_json=? WHERE approval_id=?")
      .run(new Date().toISOString(),JSON.stringify(result),approvalId);
    this.ledger.audit(approvalId,actor,"aws_remediation_executed",JSON.stringify(result));
    return result;
  }

  async reconcileVerifiedSavings():Promise<number>{
    const rows=this.db.prepare("SELECT approval_id,tenant_id,resource_id,created_at FROM executor_runs WHERE status='completed' AND completed_at IS NOT NULL AND NOT EXISTS(SELECT 1 FROM verified_ledger v WHERE v.tenant_id=executor_runs.tenant_id AND v.source='finops' AND v.source_ref=executor_runs.approval_id||':'||executor_runs.resource_id)").all() as Array<{approval_id:string;tenant_id:string;resource_id:string;created_at:string}>;
    let inserted=0;
    for(const item of rows){
      const executedAt=new Date(item.created_at);
      if(Date.now()-executedAt.getTime()<60*86400000) continue;
      const tenant=this.tenants.get(item.tenant_id); if(!tenant) continue;
      const region=tenant.credentials.aws?.region??process.env.AWS_REGION??"us-east-1";
      const client=new CostExplorerClient({region:"us-east-1",...(tenant.credentials.aws?{credentials:tenant.credentials.aws}:{})});
      const end=new Date(executedAt); end.setUTCDate(end.getUTCDate()+60);
      const startBefore=new Date(executedAt); startBefore.setUTCDate(startBefore.getUTCDate()-30);
      const startAfter=new Date(executedAt); startAfter.setUTCDate(startAfter.getUTCDate()+30);
      const iso=(d:Date)=>d.toISOString().slice(0,10);
      try{
        const query=async(start:Date,endDate:Date)=>{
          const response=await client.send(new GetCostAndUsageCommand({TimePeriod:{Start:iso(start),End:iso(endDate)},
            Granularity:"MONTHLY",Metrics:["UnblendedCost"],Filter:{Dimensions:{Key:"RESOURCE_ID",Values:[item.resource_id]}}}));
          return (response.ResultsByTime??[]).reduce((sum,p)=>sum+Number(p.Total?.UnblendedCost?.Amount??0),0);
        };
        const [before,after]=await Promise.all([query(startBefore,executedAt),query(startAfter,end)]);
        if(!(before>0&&after>=0&&before>after)) continue;
        const savings=Math.round((before-after)*100)/100;
        if(savings<=0) continue;
        const ledger=new Ledger(this.db,tenant.performanceFeePercent/100);
        const entry=ledger.record({tenantId:item.tenant_id,source:"finops",sourceRef:item.approval_id+":"+item.resource_id,
          amountUsd:savings,evidence:{provider:"AWS Cost Explorer",resourceId:item.resource_id,
            baselinePeriod:{start:iso(startBefore),end:iso(executedAt)},comparisonPeriod:{start:iso(startAfter),end:iso(end)},
            baselineCostUsd:before,comparisonCostUsd:after,method:"resource_id_unblended_cost_delta"},
          verifiedBy:"aws-cost-explorer-resource-level"});
        if(entry.inserted) inserted++;
      }catch(error){this.ledger.audit(item.approval_id,"system","savings_verification_unavailable",String(error).slice(0,500));}
    }
    return inserted;
  }
}
