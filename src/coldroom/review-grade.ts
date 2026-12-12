import {code,size} from "../pack/limits.js";
import {stableOrigins,type Warehouse,type Origin} from "../pack/warehouse.js";
import type {Class,Grade} from "./documents.js";
import {Custody} from "./custody.js";

type SetOfGrade={sample:string;bay:string;when:number;assessors:string[];amount:number|null;grade:Class|null;proof:Origin[]};
function inspectSample(group: {grade:Grade;source:Origin}[]):SetOfGrade {
 const {grade:first}=group[0];
 const proof=stableOrigins(group.map(row=>row.source));
 const equal=group.every(item=>item.grade.actual===first.actual && item.grade.quantified===first.quantified);
 return {sample:first.sample,bay:first.bay,when:first.at,
  assessors:[...new Set(group.map(item=>item.grade.assessor))].sort(),amount:equal?first.quantified:null,
  grade:equal?first.actual:null,proof};
}

export function reviewSampling(store:Warehouse,lot:string,bay:string,asOf:number,maximum:number) {
 code(lot);
 code(bay);
 size(asOf,0,4_000_000_000,"sampling time outside range");
 size(maximum,1,160,"displayed sample count");
 const report=new Custody(store,asOf).trace(lot);
 const lastEntry=report.available?report.events.filter(row=>row.recipient===bay).at(-1)?.minute??null:null;
 const sampled=new Map<string,{grade:Grade;source:Origin}[]>();
 for(const row of store.documents){
  const grade=row.document;
  if(grade.kind!=="grade" || grade.lot!==lot || grade.bay!==bay || grade.at>asOf) continue;
  const key=grade.sample+":"+grade.at;
  const matching=sampled.get(key)??[];
  matching.push({grade,source:row.where});
  sampled.set(key,matching);
 }
 const candidates=[...sampled.values()].map(inspectSample).sort((a,b)=>b.when-a.when ||
   a.sample.localeCompare(b.sample,"en"));
 const atBay=report.available?report.locations.find(item=>item.bay===bay):null;
 const active=new Set(atBay?.proof.map(where=>[where.catalog,where.physical].join(":"))??[]);
 const groups=candidates.slice(0,maximum).map(sample=>{
  const flags={recordedBeforeTransfer:lastEntry!==null && sample.when<lastEntry,
   conflict:sample.grade===null,
   usedByPresentDecision:sample.proof.some(row=>active.has([row.catalog,row.physical].join(":")))};
  return {...sample,...flags};
 });
 return {lot,bay,asOf,lastEntry,stock:atBay?.count??null,permitted:atBay?.passed??null,total:candidates.length,
  groups,more:Math.max(0,candidates.length-maximum)};
}

export function panelSpread(store:Warehouse,lot:string,cutoff:number,max:number){
 code(lot);
 size(cutoff,0,4_000_000_000,"panel cutoff outside range");
 size(max,1,200,"panel display capacity");
 const entries=new Map<string,{stations:Set<string>;samples:Set<string>;proof:Origin[];risk:number}>();
 for(const item of store.documents){
  const source=item.document;
  if(source.kind!=="grade" || source.lot!==lot || source.at>cutoff) continue;
  const old=entries.get(source.assessor)??{stations:new Set(),samples:new Set(),proof:[],risk:0};
  old.stations.add(source.bay);
  const key=[source.bay,source.sample,source.at].join(":");
  if(old.samples.has(key)) old.risk++;
  old.samples.add(key);
  old.proof.push(item.where);
  entries.set(source.assessor,old);
 }
 const reports=[...entries].sort(([a],[b])=>a.localeCompare(b,"en")).map(([assessor,state])=>{
  const points=stableOrigins(state.proof);
  return {assessor,bays:[...state.stations].sort(),samples:state.samples.size,repeated:state.risk,
   packed:points.reduce((n,row)=>n+row.length,0),documents:points.length};
 });
 return {lot,cutoff,reports:reports.slice(0,max),omitted:Math.max(0,reports.length-max)};
}
