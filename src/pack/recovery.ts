import {readBoxes,makeContainer,type Report} from "./directory.js";
import {code,packedLimit,size,unpackedBudget} from "./limits.js";
import {memoryReader,originKey,stableOrigins,study,type Origin,type Pallet,type Warehouse} from "./warehouse.js";
import {Custody} from "../coldroom/custody.js";
import {decodeDocument} from "../coldroom/documents.js";

type Match={old:Origin;replacement:Origin;relocated:boolean};
type Gap={where:Origin;cause:string};
type EvidenceReport={matched:Match[];pending:Gap[];expandedBytes:number;physicalBytes:number};

export function repackVerified(raw:Buffer,limit:number,mode:"plain"|"deflate"){
 size(limit,1,packedLimit,"outgoing catalog limit");
 const preview=readBoxes(raw);
 const valid:Extract<Report,{state:"decoded"}>[]=[];
 const held=[];
 for(const item of preview.records){
  if(item.state==="held"){
   held.push({box:item.id,ordinal:item.path,issue:item.reason});
   continue;
  }
  try {
   decodeDocument(item.material);
   valid.push(item);
  }catch(error){
   if(!(error instanceof RangeError || error instanceof TypeError || error instanceof SyntaxError)) throw error;
   held.push({box:item.id,ordinal:item.path,issue:error.message});
  }
 }
 if(valid.length===0) return {written:false as const,reason:"container does not have an independently intact box",held};
 let bytes;
 try {
  bytes=makeContainer(valid.map(({id,material})=>({id,material,compressed:mode==="deflate"})));
 }catch(error){
  if(!(error instanceof RangeError)) throw error;
  return {written:false as const,reason:error.message,held};
 }
 if(bytes.length>limit) return {written:false as const,reason:"verified container is larger than the allocated capacity",bytes:bytes.length,held};
 const inspected=readBoxes(bytes);
 const written=inspected.records.filter(row=>row.state==="decoded");
 if(written.length!==valid.length || written.some((row,i)=>row.descriptor.digest!==valid[i].descriptor.digest)){
  throw new Error("repacked container cannot provide the same verified boxes");
 }
 return {written:true as const,bytes,boxes:valid.map(row=>row.id),held};
}

export function compareCatalogs(old:Pallet[],fresh:Pallet[],cutoff:number,maximum:number){
 size(maximum,1,36*1024*1024,"combined inspection allocation");
 const sizeOf=[...old,...fresh].reduce((sum,row)=>sum+row.bytes.length,0);
 if(sizeOf>maximum) throw new RangeError("catalog comparison exceeds its input allocation");
 const before=study(old);
 const next=study(fresh);
 const first=new Custody(before,cutoff);
 const second=new Custody(next,cutoff);
 const outcome=[];
 for(const lot of [...new Set([...first.lots(),...second.lots()])].sort()){
  const a=first.trace(lot),b=second.trace(lot);
  const before=a.available?a.availableStems:null;
  const now=b.available?b.availableStems:null;
  if(before===now) continue;
  outcome.push({lot,before,now,prior:a.issues.map(row=>row.reason),present:b.issues.map(row=>row.reason)});
 }
 return {cutoff,requestedBytes:sizeOf,outcome,oldIncidents:before.exceptions,newIncidents:next.exceptions};
}

export async function verifyReplacements(old:Warehouse,fresh:Pallet[],catalog:string,maximum:number):Promise<EvidenceReport>{
 code(catalog);
 size(maximum,1,3*1024*1024,"replacement inspection cap");
 const proposed=study(fresh);
 const existing=new Map<string,Origin[]>();
 for(const item of proposed.documents){
  const where=item.where;
  const list=existing.get(where.checksum)??[];
  list.push(where);
  existing.set(where.checksum,list);
 }
 const read=memoryReader(fresh,unpackedBudget);
 const matched:Match[]=[]; const pending:Gap[]=[];
 let expandedBytes=0,physicalBytes=0;
 const cache=new Map<string,boolean>();
 const originals=stableOrigins(old.documents.filter(row=>row.where.catalog===catalog).map(row=>row.where));
 for(const where of originals){
  const possibilities=stableOrigins(existing.get(where.checksum)??[]);
  let replacement:Origin|null=null;
  for(const option of possibilities){
   const key=originKey(option);
   if(cache.get(key)===true){replacement=option;break;}
   if(cache.get(key)===false) continue;
   if(physicalBytes+option.length>maximum) break;
   physicalBytes+=option.length;
   const bytes=await read(option);
   if(!bytes){cache.set(key,false);continue;}
   if(expandedBytes+bytes.length>maximum){cache.set(key,false);continue;}
   expandedBytes+=bytes.length;
   cache.set(key,true);
   replacement=option;
   break;
  }
  if(replacement) matched.push({old:where,replacement,relocated:originKey(where)!==originKey(replacement)});
  else pending.push({where,cause:possibilities.length?"replacement exceeds evidence limit":"no material with the same verified checksum"});
 }
 return {matched,pending,expandedBytes,physicalBytes};
}
