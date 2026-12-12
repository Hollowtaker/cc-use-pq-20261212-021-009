import {code,size} from "../pack/limits.js";
import {stableOrigins,type Warehouse,type Origin} from "../pack/warehouse.js";
import {Custody} from "./custody.js";
import type {Class} from "./documents.js";

function locationKey(location:{bay:string;count:number;passed:number;actual:Class|null}){
 return [location.bay,location.count,location.passed,location.actual].join(":");
}

export function history(store:Warehouse,lot:string,start:number,end:number,limit:number){
 code(lot);
 size(start,0,3_999_999_999,"history start minute");
 size(end,start+1,4_000_000_000,"history end minute");
 size(limit,1,200,"displayed history rows");
 const subset=store.documents.filter(({document:d})=>(d.kind==="lot" ? d.id : d.lot)===lot);
 const changes=new Set([start,end]);
 for(const {document:d} of subset){
  if(d.kind==="lot"){
   if(d.arrival>start && d.arrival<end) changes.add(d.arrival);
   if(d.latest>=start && d.latest<end-1) changes.add(d.latest+1);
  } else if(d.at>start && d.at<end) changes.add(d.at);
 }
 if(changes.size>250) throw new RangeError("scheduled inspection exceeds timeline count");
 const minutes=[...changes].sort((a,b)=>a-b);
 const states=[];
 let previous="";
 for(const [index,from] of minutes.slice(0,-1).entries()){
  const row=new Custody({documents:subset},from).trace(lot);
  const places=row.available?row.locations.map(locationKey):[];
  const digest=JSON.stringify([places,row.available?row.availableStems:null,row.issues.map(issue=>issue.reason)]);
  if(digest===previous){
   states.at(-1)!.through=minutes[index+1];
  } else {
   const points=row.available?row.origin:stableOrigins(row.issues.flatMap(issue=>issue.origin));
   states.push({from,through:minutes[index+1],known:row.available,places,stems:row.available?row.availableStems:null,
     proofBytes:points.reduce((n,p)=>n+p.length,0),issues:row.issues.map(issue=>issue.reason)});
   previous=digest;
  }
 }
 return {lot,first:start,last:end,events:states.slice(0,limit),more:Math.max(0,states.length-limit)};
}

export function movementClaims(store:Warehouse,lot:string,from:number,to:number){
 code(lot);
 size(from,0,3_999_999_999,"first handoff time");
 size(to,from+1,4_000_000_000,"last handoff time");
 const now=new Custody(store,to).trace(lot);
 if(!now.available) return {known:false as const,reason:now.cause};
 const entered=now.events.filter(row=>row.minute>=from);
 const balance=new Map<string,{received:number;released:number;proof:Origin[]}>();
 function update(bay:string,amount:number,proof:Origin[]){
  const row=balance.get(bay)??{received:0,released:0,proof:[]};
  if(amount<0) row.released-=amount;
  else row.received+=amount;
  row.proof.push(...proof);
  balance.set(bay,row);
 }
 for(const step of entered){
  update(step.origin,-step.pieces,step.proof);
  update(step.recipient,step.pieces,step.proof);
 }
 return {known:true as const,lot,from,to,entered,issues:now.issues,
  stations:[...balance].sort(([a],[b])=>a.localeCompare(b,"en")).map(([bay,row])=>{
   const proof=stableOrigins(row.proof);
   return {bay,received:row.received,released:row.released,balance:row.received-row.released,
    bytes:proof.reduce((n,p)=>n+p.length,0)};
  })};
}

export function gradeDrift(store:Warehouse,lot:string,bay:string,from:number,to:number){
 code(lot);
 code(bay);
 size(to,from,4_000_000_000,"comparison minute outside bounds");
 const prior=new Custody(store,from).trace(lot);
 const fresh=new Custody(store,to).trace(lot);
 const a=prior.available?prior.locations.find(item=>item.bay===bay):null;
 const b=fresh.available?fresh.locations.find(item=>item.bay===bay):null;
 const proof=stableOrigins([...(a?.proof??[]),...(b?.proof??[])]);
 return {lot,bay,from,to,prior:a?{count:a.count,passed:a.passed,grade:a.actual}:null,
  next:b?{count:b.count,passed:b.passed,grade:b.actual}:null,
  moved:fresh.available?fresh.events.filter(row=>row.minute>from && (row.origin===bay || row.recipient===bay)):[],
  proof,physical:proof.reduce((n,row)=>n+row.length,0)};
}
