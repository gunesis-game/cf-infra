export type Query=(query:string,variables:Record<string,string>)=>Promise<unknown>;
// Never print provider messages, response bodies, credentials or arbitrary errors.
const reasons=new Set(["graphql-errors","empty-result","unexpected-account","incomplete-result","invalid-metric","unexpected-aggregate","unexpected-action","transport-failure","invalid-response"]);
export class AnalyticsFailure extends Error {
 readonly reason:string;
 readonly status?:number;
 constructor(reason:string,status?:number){super(reason);this.reason=reason;this.status=status;}
}
export function describeFailure(error:unknown){
 if(error instanceof AnalyticsFailure&&reasons.has(error.reason))return {reason:error.reason,...(Number.isInteger(error.status)&&error.status!>=100&&error.status!<=599?{httpStatus:error.status}:{})};
 return {reason:"transport-failure"};
}
export function analyticsRows(response:unknown,key:string):any[]{
 const r=response as any;
 if(r?.errors?.length)throw new AnalyticsFailure("graphql-errors");
 if(!Array.isArray(r?.data?.viewer?.accounts)||r.data.viewer.accounts.length!==1)throw new AnalyticsFailure("unexpected-account");
 const result=r.data.viewer.accounts[0][key];
 if(!Array.isArray(result))throw new AnalyticsFailure("invalid-response");
 if(!result.length)throw new AnalyticsFailure("empty-result");
 if(result.length>=100)throw new AnalyticsFailure("incomplete-result");
 return result;
}
export function analyticsRow(response:unknown,key:string):any{
 const result=analyticsRows(response,key);
 if(result.length!==1)throw new AnalyticsFailure("unexpected-aggregate");
 return result[0];
}
export function metricValue(value:unknown):number{
 if(typeof value!=="number"||!Number.isFinite(value)||value<0)throw new AnalyticsFailure("invalid-metric");
 return value;
}
