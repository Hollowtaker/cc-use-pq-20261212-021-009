import {properties,code,size} from "../pack/limits.js";
import {originKey,stableOrigins,type Warehouse,type Origin} from "../pack/warehouse.js";
import {issueHandoff,readHandoff,type Read,maxMaterial} from "./proof.js";

type Revision={record:ReturnType<typeof readHandoff>;where:Origin[]};
export function receiptIndex(receipts:unknown[],cutoff:number,limit:number){
 size(receipts.length,1,42,"receipt index count");
 size(cutoff,0,4_000_000_000,"receipt index cutoff");
 size(limit,1,120,"receipt detail capacity");
 const results=new Map<string,Revision[]>();
 const invalid=[];
 const later=[];
 for(const [index,raw] of receipts.entries()){
  let record;
  try{record=readHandoff(raw);}
  catch(error){
   if(!(error instanceof RangeError || error instanceof TypeError)) throw error;
   invalid.push({index,cause:error.message});
   continue;
  }
  if(record.summary.cutoff>cutoff){later.push(index);continue;}
  const identity=[record.summary.lot,record.summary.bay].join(":");
  const stack=results.get(identity)??[];
  stack.push({record,where:record.ordered});
  results.set(identity,stack);
 }
 const files=[...results].sort(([a],[b])=>a.localeCompare(b,"en")).map(([identity,stack])=>{
  stack.sort((a,b)=>a.record.summary.cutoff-b.record.summary.cutoff);
  const old=stack[0].record.summary,current=stack.at(-1)!.record.summary;
  const distinct=stableOrigins(stack.flatMap(row=>row.where));
  return {identity,visitCount:stack.length,oldest:old.cutoff,latest:current.cutoff,
   initialGrade:old.actual,currentGrade:current.actual,initialPieces:old.pieces,currentPieces:current.pieces,
   uniquePacked:distinct.reduce((n,row)=>n+row.length,0),storedPacked:stack.reduce((n,row)=>n+row.record.packed,0)};
 });
 return {cutoff,data:files.slice(0,limit),omitted:Math.max(0,files.length-limit),invalid,later};
}

export async function reconsiderHandoff(store:Warehouse,old:unknown,input:unknown,read:Read){
 const previous=readHandoff(old);
 const query=properties(input,["at","minimum","budget","bay"]);
 const cutoff=size(query.at,previous.summary.cutoff,4_000_000_000,"reissued receipt predates the original");
 const budget=size(query.budget,1,maxMaterial,"reissued evidence allocation exceeds limit");
 const minimum=size(query.minimum,1,100000,"requested grade count");
 const bay=code(query.bay);
 const approved=await issueHandoff(store,{lot:previous.summary.lot,at:cutoff,bay,minimum,budget},read);
 const verifiedOld=[];
 const absentOld=[];
 for(const where of previous.ordered) {
  if(await read(where)) verifiedOld.push(where);
  else absentOld.push(where);
 }
 if(!approved.released) return {arrived:false as const,reason:approved.reason,original:previous.summary,verifiedOld,absentOld};
 const next=readHandoff(approved.proof);
 const verified=new Set(verifiedOld.map(originKey));
 const extra=next.ordered.filter(row=>!verified.has(originKey(row)));
 return {arrived:true as const,original:previous.summary,current:next.summary,additionalPacked:extra.reduce((n,piece)=>n+piece.length,0),
  newReceipt:approved.proof,extra,verifiedOld,absentOld};
}
