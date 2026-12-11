import type { KeyValueStore } from "./contract.ts";
export type Operation="get"|"put"|"delete";
export type Budget=Readonly<Record<Operation,number>>;
export interface Reservation {
  /** Atomically reserve against both account and plugin limits; fail closed. */
  reserve(plugin:string,operation:Operation):Promise<boolean>;
}
export interface Backend {
  get(key:string):Promise<string|null>;
  put(key:string,value:string):Promise<void>;
  delete(key:string):Promise<void>;
}
export const MAX_DAILY:Budget=Object.freeze({get:50000,put:500,delete:500});
export function validateBudget(budget:Budget):void{
  for(const operation of ["get","put","delete"] as const){
    if(!Number.isSafeInteger(budget[operation])||budget[operation]<0||budget[operation]>MAX_DAILY[operation])throw Error("Invalid KV budget");
  }
}
export function scopedKV(plugin:string,backend:Backend,reservation:Reservation):KeyValueStore{
  if(!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(plugin))throw Error("Invalid plugin");
  const encoder=new TextEncoder();
  function key(value:string){
    if(typeof value!=="string"||!value.length)throw Error("Invalid KV key");
    const full=encodeURIComponent(plugin)+":"+value;
    if(encoder.encode(full).length>512)throw Error("KV key too large");
    return full;
  }
  async function reserve(operation:Operation){
    if(await reservation.reserve(plugin,operation)!==true)throw Error("KV budget exhausted");
  }
  return Object.freeze({
    async get(value:string){const k=key(value);await reserve("get");return backend.get(k);},
    async put(value:string,data:string){const k=key(value);if(typeof data!=="string"||encoder.encode(data).length>16384)throw Error("KV value exceeds local 16 KiB limit");await reserve("put");await backend.put(k,data);},
    async delete(value:string){const k=key(value);await reserve("delete");await backend.delete(k);}
  });
}
