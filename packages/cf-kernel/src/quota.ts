import {validateBudget} from "./kv.ts";
import type {Budget,Operation,Reservation} from "./kv.ts";

type Counts=Record<Operation,number>;
type Period={id:string;total:Counts;plugins:Record<string,Counts>};
export type QuotaState={day:Period;month:Period;storage?:StorageLedger};
export type StorageLedger={total:number;plugins:Record<string,number>};
export const WRITE_RESERVATION_BYTES=16_384+512;
export const MAX_STORAGE_BYTES=500_000_000;
export type Allocation={daily:Budget;monthly:Budget};
export type QuotaConfig={account:Allocation;plugins:Readonly<Record<string,Allocation>>;storage?:{account:number;plugins:Readonly<Record<string,number>>}};
/** Store must provide a serializable, durable read-modify-write transaction.
 * No backend operation may start before the transaction commits. */
export interface AtomicQuotaStore {
  transact<T>(update:(previous:QuotaState|null)=>{state:QuotaState|null;result:T}):Promise<T>;
}
const operations=["get","put","delete"] as const;
const empty=():Counts=>({get:0,put:0,delete:0});
function period(id:string):Period{return {id,total:empty(),plugins:Object.create(null)};}
function validateAllocation(a:Allocation){
  validateBudget(a.daily);
  for(const op of operations){
    if(!Number.isSafeInteger(a.monthly[op])||a.monthly[op]<0||a.monthly[op]>a.daily[op]*31)throw Error("Invalid monthly quota");
  }
}
function checkPeriod(p:Period,pattern:RegExp){
  if(!pattern.test(p.id)||!p.plugins||typeof p.plugins!=="object")throw Error("Invalid persisted quota state");
  for(const op of operations){
    const values=Object.values(p.plugins).map(c=>c[op]);
    if(!Number.isSafeInteger(p.total[op])||p.total[op]<0||values.some(v=>!Number.isSafeInteger(v)||v<0)||values.reduce((a,b)=>a+b,0)!==p.total[op])throw Error("Invalid persisted quota counters");
  }
}
export function createQuotaCoordinator(config:QuotaConfig,store:AtomicQuotaStore,now=Date.now):Reservation{
  const fixed=structuredClone(config);
  validateAllocation(fixed.account);
  for(const [name,a] of Object.entries(fixed.plugins)){
    if(!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name))throw Error("Invalid plugin allocation");
    validateAllocation(a);
  }
  for(const op of operations){
    for(const interval of ["daily","monthly"] as const){
      if(Object.values(fixed.plugins).reduce((n,a)=>n+a[interval][op],0)>fixed.account[interval][op])throw Error("Plugin allocations exceed account budget");
    }
  }
  if(fixed.storage){
    const s=fixed.storage;
    const valid=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_STORAGE_BYTES;
    if(!valid(s.account)||Object.entries(s.plugins).some(([name,n])=>!Object.hasOwn(fixed.plugins,name)||!valid(n))||Object.values(s.plugins).reduce((a,b)=>a+b,0)>s.account)throw Error("Invalid storage allocation");
    if(Object.keys(fixed.plugins).some(name=>!Object.hasOwn(s.plugins,name)))throw Error("Missing storage allocation");
  }
  return Object.freeze({
    async reserve(plugin:string,operation:Operation):Promise<boolean>{
      if(!Object.hasOwn(fixed.plugins,plugin)||!operations.includes(operation))return false;
      return store.transact(previous=>{
        // Read the trusted clock inside the transaction, including on retries.
        const timestamp=new Date(now()).toISOString();
        const day=timestamp.slice(0,10),month=timestamp.slice(0,7);
        if(previous){
          checkPeriod(previous.day,/^\d{4}-\d{2}-\d{2}$/);
          checkPeriod(previous.month,/^\d{4}-\d{2}$/);
          if(previous.day.id>day||previous.month.id>month)throw Error("Quota clock moved backwards");
        }
        const state:QuotaState={
          day:previous?.day.id===day?structuredClone(previous.day):period(day),
          month:previous?.month.id===month?structuredClone(previous.month):period(month),
          ...(previous?.storage?{storage:structuredClone(previous.storage)}:{})
        };
        if(fixed.storage){
          if(previous&&!previous.storage)throw Error("Storage ledger absent; explicit initialization required");
          state.storage??={total:0,plugins:Object.create(null)};
          const ledger=state.storage;
          const counts=Object.values(ledger.plugins);
          if(!Number.isSafeInteger(ledger.total)||ledger.total<0||counts.some(n=>!Number.isSafeInteger(n)||n<0)||counts.reduce((a,b)=>a+b,0)!==ledger.total)throw Error("Invalid storage ledger");
          if(operation==="put"){
            const count=Object.hasOwn(ledger.plugins,plugin)?ledger.plugins[plugin]:0;
            if(ledger.total+WRITE_RESERVATION_BYTES>fixed.storage.account||count+WRITE_RESERVATION_BYTES>fixed.storage.plugins[plugin])return {state:previous,result:false};
            Object.defineProperty(ledger.plugins,plugin,{value:count+WRITE_RESERVATION_BYTES,enumerable:true,writable:true,configurable:true});
            ledger.total+=WRITE_RESERVATION_BYTES;
          }
        }else if(previous?.storage)throw Error("Storage accounting cannot be disabled");
        const allocation=fixed.plugins[plugin];
        for(const [p,interval] of [[state.day,"daily"],[state.month,"monthly"]] as const){
          const count=Object.hasOwn(p.plugins,plugin)?p.plugins[plugin][operation]:0;
          if(p.total[operation]>=fixed.account[interval][operation]||count>=allocation[interval][operation])return {state:previous,result:false};
        }
        for(const p of [state.day,state.month]){
          if(!Object.hasOwn(p.plugins,plugin))Object.defineProperty(p.plugins,plugin,{value:empty(),enumerable:true,writable:true,configurable:true});
          p.plugins[plugin][operation]++;
          p.total[operation]++;
        }
        return {state,result:true};
      });
    }
  });
}
