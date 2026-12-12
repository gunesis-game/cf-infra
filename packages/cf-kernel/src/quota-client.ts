import type {Operation,Reservation} from "./kv.ts";
export const QUOTA_OBJECT_NAME="cf-infra-account-quota-v1";
export interface QuotaNamespace {
  getByName(name:string):{reserve(plugin:string,operation:Operation):Promise<boolean>};
}
/** Binding only; never exposed to plugins or routed over public HTTP. */
export function quotaClient(namespace:QuotaNamespace):Reservation{
  return Object.freeze({
    async reserve(plugin:string,operation:Operation){
      return await namespace.getByName(QUOTA_OBJECT_NAME).reserve(plugin,operation)===true;
    }
  });
}
