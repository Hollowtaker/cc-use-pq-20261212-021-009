import {code,size} from "../pack/limits.js";
import {stableOrigins,type Observed,type Origin,type Warehouse} from "../pack/warehouse.js";
import {classes,type Class,type Document,type Grade,type Lot,type Move,type Witness} from "./documents.js";

export type Held={id:string;reason:string;origin:Origin[]};
type Kind<T>={record:T;origin:Origin[]};
type Event={id:string;minute:number;origin:string;recipient:string;pieces:number;proof:Origin[]};
type Selection={lot:Lot|null;found:Origin[];grades:Kind<Grade>[];moves:Kind<Move>[];witnesses:Kind<Witness>[];issues:Held[]};

function empty():Selection { return {lot:null,found:[],grades:[],moves:[],witnesses:[],issues:[]}; }

function ident(record:Document) { return record.kind+":"+record.id; }
function time(record:Document) { return record.kind==="lot" ? record.arrival : record.at; }
function compareTime<T extends {id:string;at:number}>(a:T,b:T) { return a.at-b.at || a.id.localeCompare(b.id,"en"); }

function select(records:Observed[],at:number) {
 const result=empty();
 const all=new Map<string,Map<string,{document:Document;origin:Origin[]}>>();
 for (const {document,where} of records) {
  if (time(document)>at) continue;
  const key=ident(document);
  const previous=all.get(key)??new Map();
  const normalized=JSON.stringify(document);
  const receipt=previous.get(normalized)??{document,origin:[]};
  receipt.origin.push(where);
  previous.set(normalized,receipt);
  all.set(key,previous);
 }
 for (const [key,options] of all) {
  if (options.size!==1) {
   result.issues.push({id:key,reason:"more than one original claims the same document",origin:stableOrigins([...options.values()].flatMap(row=>row.origin))});
   continue;
  }
  const [known]=options.values();
  const document=known.document;
  switch(document.kind) {
   case "lot":result.lot=document; result.found=stableOrigins(known.origin); break;
   case "grade":result.grades.push({record:document,origin:stableOrigins(known.origin)}); break;
   case "move":result.moves.push({record:document,origin:stableOrigins(known.origin)}); break;
   case "witness":result.witnesses.push({record:document,origin:stableOrigins(known.origin)}); break;
  }
 }
 return result;
}

function individualProof(
 claim:Kind<Move>,found:Kind<Witness>[],issues:Held[],
) {
 const record=claim.record;
 const eligible:{release:Kind<Witness>[];accept:Kind<Witness>[]}={release:[],accept:[]};
 for (const row of found) {
  const proof=row.record;
  const owner=proof.side==="accept" ? record.recipient:record.origin;
  if (proof.at<record.at || proof.bay!==owner || proof.accepted>record.pieces) {
   issues.push({id:proof.id,reason:"witness does not match the facility, time or quantity",origin:row.origin});
  } else eligible[proof.side].push(row);
 }
 const a=eligible.release,b=eligible.accept;
 if (a.length===0 || b.length===0) {
  issues.push({id:record.id,reason:"handoff is missing independent facility evidence",
   origin:stableOrigins([...claim.origin,...a.flatMap(row=>row.origin),...b.flatMap(row=>row.origin)])});
  return null;
 }
 const choices=[a,b].map(items=>{
  const last=items.reduce((n,item)=>Math.max(n,item.record.at),0);
  return items.filter(row=>row.record.at===last);
 });
 const verdicts=choices.map(items=>new Set(items.map(row=>row.record.accepted)));
 const origins=stableOrigins([...claim.origin,...choices.flatMap(rows=>rows.flatMap(row=>row.origin))]);
 const established=verdicts.every(row=>row.size===1) && choices[0][0].record.accepted===choices[1][0].record.accepted;
 if (!established) {
  issues.push({id:record.id,reason:"release and acceptance quantities differ",origin:origins});
  return null;
 }
 return {count:choices[0][0].record.accepted,at:Math.max(...choices.map(row=>row[0].record.at)),origin:origins};
}

function transfer(selection:Selection,lot:Lot,at:number) {
 const stock=new Map<string,number>([[lot.initialBay,lot.quantity]]);
 const transferProof=new Map<string,Kind<Witness>[]>();
 for (const row of selection.witnesses) {
  const name=row.record.move;
  const list=transferProof.get(name)??[];
  list.push(row);
  transferProof.set(name,list);
 }
 const releases=[];
 for (const move of selection.moves) {
  if (move.record.at<lot.arrival || move.record.at>lot.latest) {
   selection.issues.push({id:move.record.id,reason:"movement proposal outside lot operating window",origin:move.origin});
   continue;
  }
  const signed=individualProof(move,transferProof.get(move.record.id)??[],selection.issues);
  if (!signed || signed.count===0) continue;
  releases.push({at:signed.at,id:move.record.id,source:move.record.origin,destination:move.record.recipient,signed});
 }
 const events:Event[]=[];
 for (const row of releases.sort(compareTime)) {
  const held=stock.get(row.source)??0;
  if (row.at>Math.min(lot.latest,at) || held<row.signed.count) {
   selection.issues.push({id:row.id,reason:"handoff has insufficient verified cold-room stock or arrived late",origin:row.signed.origin});
   continue;
  }
  stock.set(row.source,held-row.signed.count);
  stock.set(row.destination,(stock.get(row.destination)??0)+row.signed.count);
  events.push({id:row.id,minute:row.at,origin:row.source,recipient:row.destination,
   pieces:row.signed.count,proof:row.signed.origin});
 }
 return {stock,events};
}

function classifyBay(selection:Selection,lot:Lot,bay:string,standing:number,events:Event[]) {
 const arrival=Math.max(lot.arrival,...events.filter(event=>event.recipient===bay).map(event=>event.minute));
 const ordered=selection.grades.filter(({record})=>record.bay===bay && record.at>=arrival).sort((a,b)=>compareTime(b.record,a.record));
 const latest=ordered.at(0)?.record.at;
 const group=ordered.filter(({record})=>record.at===latest);
 const samples=new Map<string,Kind<Grade>[]>();
 for (const entry of group){
  const name=entry.record.sample;
  const list=samples.get(name)??[];
  list.push(entry);
  samples.set(name,list);
 }
 let result:Class|null=null;
 let accepted=0;
 const proof:Origin[]=[];
 for (const [sample,entries] of samples) {
  const outcome=new Set(entries.map(row=>row.record.actual+":"+row.record.quantified));
  const origins=stableOrigins(entries.flatMap(row=>row.origin));
  if (outcome.size!==1) {
   selection.issues.push({id:sample,reason:"same sample has contradictory grading",origin:origins});
   continue;
  }
  const [entry]=entries;
  proof.push(...origins);
  const grade=entry.record.actual;
  if (!result || classes.indexOf(grade)>classes.indexOf(result)) result=grade;
  accepted+=entry.record.quantified;
 }
 if (accepted>standing) {
  selection.issues.push({id:bay,reason:"verified samples exceed stock in their cold room",origin:stableOrigins(proof)});
  return {class:null,passed:0,proof:stableOrigins(proof)};
 }
 if (result && classes.indexOf(result)>classes.indexOf(lot.auctionClass)) {
  selection.issues.push({id:bay,reason:"current class is below auction commitment",origin:stableOrigins(proof)});
  return {class:result,passed:0,proof:stableOrigins(proof)};
 }
 return {class:result,passed:accepted,proof:stableOrigins(proof)};
}

export class Custody {
 private readonly index=new Map<string,Observed[]>();
 readonly at:number;

 constructor(store:Pick<Warehouse,"documents">, cutoff:number) {
  this.at=size(cutoff,0,4_000_000_000,"invalid auction cutoff");
  for (const row of store.documents) {
   const d=row.document;
   const lot=d.kind==="lot"?d.id:d.lot;
   const list=this.index.get(lot)??[];
   list.push(row);
   this.index.set(lot,list);
  }
 }

 lots() { return [...this.index.keys()].sort((a,b)=>a.localeCompare(b,"en")); }

 trace(id:string) {
  const selected=select(this.index.get(code(id))??[],this.at);
  const lot=selected.lot;
  if (!lot) return {id,available:false as const,cause:"lot has no independently established auction record",issues:selected.issues};
  const {stock,events}=transfer(selected,lot,this.at);
  const locations=[];
  for (const [bay,count] of [...stock].sort(([a],[b])=>a.localeCompare(b,"en"))) {
   if (!count) continue;
   const assessed=classifyBay(selected,lot,bay,count,events);
   locations.push({bay,count,actual:assessed.class,passed:lot.latest<this.at?0:assessed.passed,proof:assessed.proof});
  }
  return {id,available:true as const,at:this.at,latest:lot.latest,species:lot.species,expected:lot.auctionClass,
   total:lot.quantity,availableStems:locations.reduce((n,row)=>n+row.passed,0),
   locations,events,issues:selected.issues.sort((a,b)=>a.id.localeCompare(b.id,"en") || a.reason.localeCompare(b.reason,"en")),
   origin:stableOrigins([...selected.found,...events.flatMap(row=>row.proof),...locations.flatMap(row=>row.proof)])};
 }
}
