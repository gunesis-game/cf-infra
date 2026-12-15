export type Reader={get<T>(path:string):Promise<T>};
// Only fixed classifications may cross the diagnostic boundary.
const reasons=new Set(["authentication-failure","authorization-failure","endpoint-unavailable","invalid-request","rate-limited","provider-failure","unexpected-http-status","network-failure","timeout","invalid-response","incomplete-response","api-rejected","transport-failure"]);
export class RestFailure extends Error{
 readonly reason:string;
 constructor(reason:string){super(reasons.has(reason)?reason:"transport-failure");this.reason=this.message;}
}
export function describeRestFailure(error:unknown){
 return error instanceof RestFailure&&reasons.has(error.reason)?error.reason:"transport-failure";
}
export function httpFailure(status:number){
 return new RestFailure(status===401?"authentication-failure":status===403?"authorization-failure":status===404||status===405||status===410?"endpoint-unavailable":status===400||status===422?"invalid-request":status===429?"rate-limited":status===408||status===504?"timeout":status>=500&&status<=599?"provider-failure":"unexpected-http-status");
}
export function transportFailure(error:unknown,signal:AbortSignal){
 return new RestFailure(signal.aborted||error instanceof DOMException&&error.name==="TimeoutError"?"timeout":"network-failure");
}
