import {randomUUID} from "node:crypto";
import {link,open,unlink} from "node:fs/promises";
import {basename,dirname,join,resolve} from "node:path";
import {code,size} from "../pack/limits.js";
import {readLocal,stableOrigins} from "../pack/warehouse.js";
import {readHandoff} from "./proof.js";

const containerLimit=5*1024*1024;
export async function putHandoff(path:string,payload:unknown){
 const release=readHandoff(payload);
 const bytes=Buffer.from(JSON.stringify(payload)+"\n");
 size(bytes.length,1,containerLimit,"serialized cabinet record exceeds allowance");
 const target=resolve(path);
 const staged=join(dirname(target),"."+basename(target)+"."+randomUUID()+".pending");
 const handle=await open(staged,"wx",0o600);
 try {
  try{
   await handle.writeFile(bytes);
   await handle.sync();
  }finally{ await handle.close(); }
  await link(staged,target);
 }finally{ await unlink(staged); }
 return {target,lot:release.summary.lot,bay:release.summary.bay,bytes:bytes.length,quantity:release.summary.pieces};
}

export async function getHandoff(path:string) {
 const file=await readLocal(path,containerLimit);
 const complete:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(file));
 return {complete,decision:readHandoff(complete)};
}

export async function compareCabinet(files:string[],label:string,at:number){
 code(label);
 size(files.length,1,20,"cabinet records count");
 size(at,0,4_000_000_000,"cabinet date");
 const exact=[];
 const unrelated=[];
 for(const file of files){
  const {decision}=await getHandoff(file);
  if(decision.summary.lot!==label || decision.summary.cutoff>at){unrelated.push(file);continue;}
  exact.push({file,decision});
 }
 exact.sort((a,b)=>a.decision.summary.cutoff-b.decision.summary.cutoff || a.file.localeCompare(b.file,"en"));
 const points=stableOrigins(exact.flatMap(row=>row.decision.ordered));
 const qualified=exact.map(({file,decision})=>({file,time:decision.summary.cutoff,bay:decision.summary.bay,
  stems:decision.summary.pieces,grade:decision.summary.actual,bytes:decision.physical}));
 return {label,at,qualified,unrelated,uniquePacked:points.reduce((sum,row)=>sum+row.length,0)};
}
