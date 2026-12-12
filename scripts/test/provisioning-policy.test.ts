import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluateProvisioningPlan as evaluate} from "../provisioning-policy.ts";
const requirement={metric:"workers-requests",unit:"count",period:"daily",additional:20} as const;
const evidence={metric:requirement.metric,unit:requirement.unit,period:requirement.period,includedLimit:100,accountWideUpperBound:10,quality:"verified-upper-bound"} as const;
test("planning aggregates shared dimensions and permits exact half ceiling without live admission",()=>{
 const r=evaluate([requirement,requirement],[evidence],"verified-zero");
 assert.equal(r.status,"within-planning-ceilings");assert.equal(r.dimensions[0].projected,50);assert.equal(r.liveAdmission,"blocked");
 assert.equal(evaluate([requirement,requirement,{...requirement,additional:1}],[evidence],"verified-zero").status,"blocked");
});
test("missing or estimated evidence never establishes capacity",()=>{
 for(const rows of [[],[{...evidence,quality:"estimated"}],[{...evidence,accountWideUpperBound:null}],[{...evidence,includedLimit:null}],[{...evidence,period:"billing-period"}],[{...evidence,unit:"bytes"}]]){
  const r=evaluate([requirement],rows,"verified-zero");assert.equal(r.status,"blocked");assert.equal(r.dimensions[0].projected,null);
 }
});
test("duplicate or malformed evidence and malformed requirements fail closed",()=>{
 assert.deepEqual(evaluate([requirement],[evidence,evidence],"verified-zero").reasons,["duplicate-evidence"]);
 for(const n of [-1,NaN,Infinity,1.5,Number.MAX_SAFE_INTEGER+1]){
  assert.equal(evaluate([{...requirement,additional:n}],[evidence],"verified-zero").status,"blocked");
  assert.equal(evaluate([requirement],[{...evidence,includedLimit:n}],"verified-zero").status,"blocked");
 }
 for(const plan of [[],null,[null],[{...requirement,period:"monthly"}]])assert.equal(evaluate(plan,[evidence],"verified-zero").status,"blocked");
});
test("zero cost must be verified independently of quota capacity",()=>{
 for(const cost of ["positive","unknown",null,undefined])assert.equal(evaluate([requirement],[evidence],cost).status,"blocked");
});
test("integer overflow, odd limits and explicit zero are handled conservatively",()=>{
 assert.equal(evaluate([{...requirement,additional:Number.MAX_SAFE_INTEGER},requirement],[evidence],"verified-zero").status,"blocked");
 assert.equal(evaluate([{...requirement,additional:Number.MAX_SAFE_INTEGER}],[evidence],"verified-zero").status,"blocked");
 assert.equal(evaluate([{...requirement,additional:41}],[{...evidence,includedLimit:101}],"verified-zero").status,"blocked");
 assert.equal(evaluate([{...requirement,additional:0}],[{...evidence,includedLimit:0,accountWideUpperBound:0}],"verified-zero").status,"within-planning-ceilings");
});
