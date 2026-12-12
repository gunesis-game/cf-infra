import type {Operation,Reservation} from "./kv.ts";
/** Invocation-local attempt guard. This is not an account-wide rate limiter.
 * Charge before RPC and never refund failed or denied attempts. */
export function boundedReservation(inner:Reservation,maxAttempts=4):Reservation{
  if(!Number.isSafeInteger(maxAttempts)||maxAttempts<0||maxAttempts>4)throw Error("Invalid invocation quota attempt limit");
  let attempts=0;
  return Object.freeze({
    async reserve(plugin:string,operation:Operation){
      if(attempts>=maxAttempts)return false;
      attempts++;
      return await inner.reserve(plugin,operation)===true;
    }
  });
}
