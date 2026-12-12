import {DurableObject} from "cloudflare:workers";
import {createQuotaCoordinator} from "./quota.ts";
import {sqliteQuotaStore} from "./quota-storage.ts";
import type {QuotaConfig} from "./quota.ts";
import type {Operation,Reservation} from "./kv.ts";
import type {TransactionalStorage} from "./quota-storage.ts";
interface Env {QUOTA_CONFIG:string}
interface State {storage:TransactionalStorage}
export class QuotaCoordinator extends DurableObject<Env>{
  private readonly coordinator:Reservation;
  constructor(ctx:State,env:Env){
    super(ctx,env);
    const config=JSON.parse(env.QUOTA_CONFIG) as QuotaConfig;
    if(Object.keys(config.plugins).length>32)throw Error("Too many quota allocations");
    this.coordinator=createQuotaCoordinator(config,sqliteQuotaStore(ctx.storage));
  }
  async reserve(plugin:string,operation:Operation):Promise<boolean>{
    return this.coordinator.reserve(plugin,operation);
  }
}
