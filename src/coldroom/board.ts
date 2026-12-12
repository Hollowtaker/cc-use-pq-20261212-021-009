import {code,size} from "../pack/limits.js";
import {stableOrigins,type Origin,type Warehouse} from "../pack/warehouse.js";
import {Custody} from "./custody.js";

type Available=Extract<ReturnType<Custody["trace"]>,{available:true}>;
type Area={bay:string;held:number;released:number;graded:number;lots:Set<string>;proof:Origin[]};
type Shelf=Pick<Available,"id"|"species"|"latest"|"total"|"availableStems">;
function options(max:number) { return size(max,1,200,"display limit outside allowance"); }

export function inventory(store:Warehouse,at:number,max:number) {
 options(max);
 const inspection=new Custody(store,at);
 const rooms=new Map<string,Area>();
 const unavailable=[];
 let inspected=0;
 let qualified=0;
 for (const lot of inspection.lots()) {
  const row=inspection.trace(lot);
  if (!row.available) {
   unavailable.push({lot,cause:row.cause,claims:row.issues});
   continue;
  }
  inspected++;
  qualified+=row.availableStems;
  for (const slot of row.locations) {
   const previous=rooms.get(slot.bay)??{bay:slot.bay,held:0,released:0,graded:0,lots:new Set(),proof:[]};
   previous.held+=slot.count-slot.passed;
   previous.released+=slot.passed;
   previous.graded+=Number(slot.actual!==null);
   previous.lots.add(lot);
   previous.proof.push(...slot.proof);
   rooms.set(slot.bay,previous);
  }
 }
 const zones=[...rooms.values()].sort((a,b)=>b.held-a.held || a.bay.localeCompare(b.bay,"en"));
 const evidence=zones.slice(0,max).map(({lots,proof,...area})=>{
  const unique=stableOrigins(proof);
  return {...area,lots:[...lots].sort(),physical:unique.reduce((n,row)=>n+row.length,0),sources:unique.length};
 });
 return {through:at,inspected,qualified,zones:evidence,more:Math.max(0,zones.length-max),
  unassigned:unavailable.slice(0,max),unassignedMore:Math.max(0,unavailable.length-max),catalogIssues:store.exceptions.length};
}

export function auctionReadiness(store:Warehouse,species:string,at:number,end:number,max:number) {
 code(species);
 options(max);
 size(end,at,4_000_000_000,"invalid freshness window");
 const custody=new Custody(store,at);
 const ready:Shelf[]=[];
 const held=[];
 for(const lot of custody.lots()) {
  const row=custody.trace(lot);
  if(!row.available || row.species!==species || row.latest>end) continue;
  const fact={id:row.id,species:row.species,latest:row.latest,total:row.total,availableStems:row.availableStems};
  if(row.availableStems>0) ready.push(fact);
  else held.push({...fact,issues:row.issues.map(entry=>entry.reason)});
 }
 ready.sort((a,b)=>a.latest-b.latest || a.id.localeCompare(b.id,"en"));
 held.sort((a,b)=>a.latest-b.latest || a.id.localeCompare(b.id,"en"));
 return {species,at,ends:end,ready:ready.slice(0,max),held:held.slice(0,max),
  moreReady:Math.max(0,ready.length-max),moreHeld:Math.max(0,held.length-max)};
}

export function lostCabinet(store:Warehouse,catalog:string,at:number) {
 code(catalog);
 if(!store.catalogs.some(row=>row.name===catalog)) return {matched:false as const,issue:"source is not cataloged"};
 const previous=new Custody(store,at);
 const filtered=new Custody({documents:store.documents.filter(row=>row.where.catalog!==catalog)},at);
 const changes=[];
 for (const lot of previous.lots()) {
  const old=previous.trace(lot);
  const fresh=filtered.trace(lot);
  const oldBay=old.available?old.locations.map(({bay,count,passed})=>[bay,count,passed]):[];
  const nextBay=fresh.available?fresh.locations.map(({bay,count,passed})=>[bay,count,passed]):[];
  if(JSON.stringify(oldBay)===JSON.stringify(nextBay)) continue;
  changes.push({lot,was:oldBay,remaining:nextBay,unavailable:!fresh.available,
    issue:fresh.issues.map(row=>row.reason),prior:old.available?old.origin:[]});
 }
 return {matched:true as const,at,catalog,changes};
}
