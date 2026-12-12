import {code,properties,size} from "../pack/limits.js";
import {hash} from "../pack/directory.js";
import type {Warehouse} from "../pack/warehouse.js";
import {issueHandoff,readHandoff,type Read,maxMaterial} from "./proof.js";

type Plan={office:string;lot:string;bay:string;quantity:number;allowance:number};
type Parcel=Extract<Awaited<ReturnType<typeof issueHandoff>>,{released:true}>["proof"];
const bulkLimit=6*1024*1024;

function parse(value:unknown):Plan[] {
 if(!Array.isArray(value) || !value.length || value.length>24) throw new RangeError("invalid consignment recipient count");
 const seen=new Set<string>();
 return value.map(entry=>{
  const row=properties(entry,["office","lot","bay","quantity","allowance"]);
  const office=code(row.office);
  const lot=code(row.lot);
  const bay=code(row.bay);
  const key=[office,lot,bay].join(":");
  if(seen.has(key)) throw new Error("delivery office is repeated for the same lot");
  seen.add(key);
  return {office,lot,bay,quantity:size(row.quantity,1,100000,"invalid parcel quantity"),
   allowance:size(row.allowance,1,maxMaterial,"invalid recipient allowance")};
 });
}

export async function packConsignment(store:Warehouse,raw:unknown,cutoff:number,budget:number,read:Read){
 size(budget,1,bulkLimit,"consignment capacity outside allowed range");
 size(cutoff,0,4_000_000_000,"consignment cutoff outside allowed range");
 const requests=parse(raw);
 const cargo:{office:string;assignment:number;proof:Parcel}[]=[];
 const pending=[];
 const usedLots=new Map<string,number>();
 let consumed=0;
 for(const row of requests){
  const allowance=Math.min(row.allowance,budget-consumed);
  if(allowance<=0){pending.push({office:row.office,lot:row.lot,reason:"total consignment capacity exhausted"});continue;}
  const key=[row.lot,row.bay].join(":");
  const already=usedLots.get(key)??0;
  const need=already+row.quantity;
  if(need>100000){pending.push({office:row.office,lot:row.lot,reason:"station has no remaining consignment allocation"});continue;}
  const result=await issueHandoff(store,{lot:row.lot,bay:row.bay,minimum:need,at:cutoff,budget:allowance},read);
  if(!result.released){
   pending.push({office:row.office,lot:row.lot,reason:result.reason});
   continue;
  }
  const expense=Math.max(result.proof.physicalBytes,result.proof.packedBytes);
  if(expense+consumed>budget) throw new RangeError("verified handoff would exceed the actual bundle allocation");
  consumed+=expense;
  usedLots.set(key,need);
  cargo.push({office:row.office,assignment:row.quantity,proof:result.proof});
 }
 const packet={format:"COLD-CONSIGN-1",cutoff,budget,consumed,cargo,pending};
 return {...packet,digest:hash(Buffer.from(JSON.stringify(packet)))};
}

export function inspectConsignment(raw:unknown,forOffice:string) {
 code(forOffice);
 const input=properties(raw,["format","cutoff","budget","consumed","cargo","pending","digest"]);
 if(input.format!=="COLD-CONSIGN-1" || !Array.isArray(input.cargo) || !Array.isArray(input.pending) ||
   input.cargo.length+input.pending.length>24) throw new TypeError("invalid consignment format");
 const cutoff=size(input.cutoff,0,4_000_000_000,"invalid consignment cutoff");
 const budget=size(input.budget,1,bulkLimit,"invalid consignment capacity");
 const consumed=size(input.consumed,0,budget,"invalid declared consumption");
 const {digest:_stamp,...body}=input;
 const ordered={format:body.format,cutoff,budget,consumed,cargo:body.cargo,pending:body.pending};
 if(hash(Buffer.from(JSON.stringify(ordered)))!==input.digest) throw new RangeError("consignment contents changed");
 const usedLots=new Map<string,number>();
 const recipients=new Set<string>();
 let measured=0;
 const incoming=[];
 for(const cell of input.cargo){
  const item=properties(cell,["office","assignment","proof"]);
  const office=code(item.office);
  const acceptance=readHandoff(item.proof);
  const given=size(item.assignment,1,100000,"invalid parcel stem amount");
  const {lot,bay,pieces}=acceptance.summary;
  if(acceptance.query.at!==cutoff) throw new RangeError("parcel has different cutoff");
  const recipient=[office,lot,bay].join(":");
  if(recipients.has(recipient)) throw new RangeError("parcel recipient duplicates a previously recorded assignment");
  recipients.add(recipient);
  const identity=lot+":"+bay;
  const total=(usedLots.get(identity)??0)+given;
  if(total>pieces || total!==acceptance.query.minimum) throw new RangeError("lot was assigned more than once");
  usedLots.set(identity,total);
  measured+=Math.max(acceptance.packed,acceptance.physical);
  if(office===forOffice) incoming.push({lot,bay,given,proof:acceptance});
 }
 if(measured!==consumed) throw new RangeError("consignment byte count differs");
 const pending=input.pending.flatMap(value=>{
  const row=properties(value,["office","lot","reason"]);
  if(typeof row.reason!=="string" || !row.reason) throw new TypeError("invalid pending consignment reason");
  const office=code(row.office),lot=code(row.lot);
  return office===forOffice?[{lot,reason:row.reason}]:[];
 });
 return {office:forOffice,incoming,pending,received:incoming.reduce((n,row)=>n+row.given,0),consumed};
}
