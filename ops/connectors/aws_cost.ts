import { CostExplorerClient, GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
export type AwsCostRow = { date: string; service: string; amount: number; currency: string };
type CostGroup = { Keys?: string[]; Metrics?: { UnblendedCost?: { Amount?: string; Unit?: string } } };
type CostPeriod = { TimePeriod?: { Start?: string }; Groups?: CostGroup[] };
export function normalizeAwsCostGroups(periods: CostPeriod[]):AwsCostRow[] {
  return periods.flatMap(period=>(period.Groups??[]).map(group=>({
    date:period.TimePeriod?.Start??"",service:group.Keys?.[0]??"Unknown",
    amount:Number(group.Metrics?.UnblendedCost?.Amount??0),
    currency:group.Metrics?.UnblendedCost?.Unit??"USD"
  })));
}
export async function fetchAwsMonthlyCosts(input:{region?:string;start:string;end:string}):Promise<AwsCostRow[]> {
  const client=new CostExplorerClient({region:input.region??"us-east-1"});
  const response=await client.send(new GetCostAndUsageCommand({
    TimePeriod:{Start:input.start,End:input.end},Granularity:"MONTHLY",
    Metrics:["UnblendedCost"],GroupBy:[{Type:"DIMENSION",Key:"SERVICE"}]
  }));
  return normalizeAwsCostGroups(response.ResultsByTime??[]);
}
