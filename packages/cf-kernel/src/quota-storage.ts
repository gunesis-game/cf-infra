import type {AtomicQuotaStore,QuotaState} from "./quota.ts";
interface SqlStorage {
  exec(query:string,...bindings:(string|number)[]):{toArray():Record<string,unknown>[]};
}
export interface TransactionalStorage {
  sql:SqlStorage;
  transactionSync<T>(callback:()=>T):T;
  sync():Promise<void>;
}
const LIMIT=32768;
/** One bounded row, no history, no alarms. Never recreate a missing state row
 * after initialization: loss of counters must fail closed. */
export function sqliteQuotaStore(storage:TransactionalStorage):AtomicQuotaStore{
  return Object.freeze({
    async transact<T>(update:(previous:QuotaState|null)=>{state:QuotaState|null;result:T}):Promise<T>{
      const result=storage.transactionSync(()=>{
        const rows=storage.sql.exec("SELECT payload FROM quota_state WHERE id = 1").toArray();
        if(rows.length!==1||typeof rows[0].payload!=="string")throw Error("Quota state missing");
        const raw=rows[0].payload;
        if(raw.length>LIMIT)throw Error("Quota state exceeds budget");
        const previous=JSON.parse(raw) as QuotaState|null;
        const next=update(previous);
        if(next.state!==previous){
          const payload=JSON.stringify(next.state);
          if(payload.length>LIMIT)throw Error("Quota state exceeds budget");
          storage.sql.exec("UPDATE quota_state SET payload = ? WHERE id = 1",payload);
        }
        return next.result;
      });
      // Do not grant permission until pending writes are durable.
      await storage.sync();
      return result;
    }
  });
}
