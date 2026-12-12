import {code,properties,size} from "../pack/limits.js";
import {stableOrigins,type Warehouse,type Origin} from "../pack/warehouse.js";
import {Custody} from "./custody.js";

type Visit={station:string;species:string;minimum:number;maximum:number;slot:number;cutoff:number};
type Parcel={lot:string;stems:number;points:Origin[];stock:number};
type Available={lot:string;stems:number;latest:number;proof:Origin[]};

function visits(value:unknown){
 if(!Array.isArray(value) || !value.length || value.length>50) throw new RangeError("invalid booking requests");
 const ids=new Set<string>();
 return value.map(raw=>{
  const x=properties(raw,["station","species","minimum","maximum","slot","cutoff"]);
  const station=code(x.station);
  const species=code(x.species);
  const slot=size(x.slot,0,4_000_000_000,"invalid loading slot");
  const cutoff=size(x.cutoff,slot,4_000_000_000,"invalid loading deadline");
  const index=[station,species,slot].join(":");
  if(ids.has(index)) throw new TypeError("booking for the same lane and time repeats");
  ids.add(index);
  const minimum=size(x.minimum,1,100000,"minimum booking count");
  const maximum=size(x.maximum,minimum,100000,"maximum booking count");
  return {station,species,slot,cutoff,minimum,maximum};
 }).sort((a,b)=>a.slot-b.slot || a.cutoff-b.cutoff || a.station.localeCompare(b.station,"en") ||
   a.species.localeCompare(b.species,"en"));
}

function stock(ledger:Custody,request:Visit){
 const result:Available[]=[];
 for(const id of ledger.lots()){
  const row=ledger.trace(id);
  if(!row.available || row.species!==request.species || row.latest<request.cutoff) continue;
  const slot=row.locations.find(item=>item.bay===request.station);
  if(!slot || slot.passed===0) continue;
  result.push({lot:id,stems:slot.passed,latest:row.latest,proof:stableOrigins([...slot.proof,...row.origin])});
 }
 return result.sort((a,b)=>a.latest-b.latest || a.lot.localeCompare(b.lot,"en"));
}

export function bookingPlan(store:Warehouse,raw:unknown,through:number,totalLimit:number){
 size(through,0,4_000_000_000,"invalid stock observation time");
 size(totalLimit,1,300000,"booking truck capacity");
 const requests=visits(raw);
 const ledger=new Custody(store,through);
 const already=new Map<string,number>();
 const next=[];
 const waiting=[];
 let used=0;
 for(const request of requests){
  if(request.slot<through){
   waiting.push({request,reason:"booking has already passed"});
   continue;
  }
  const from=stock(ledger,request);
  const candidates:Parcel[]=[];
  let quantity=0;
  for(const row of from){
   const old=already.get(request.station+":"+row.lot)??0;
   const maximum=Math.min(row.stems-old,request.maximum-quantity,totalLimit-used-quantity);
   if(maximum<=0) continue;
   quantity+=maximum;
   candidates.push({lot:row.lot,stems:maximum,points:row.proof,stock:row.stems});
  }
  if(quantity<request.minimum){
   waiting.push({request,reason:"verified allocation cannot meet the station minimum",available:quantity});
   continue;
  }
  used+=quantity;
  for(const row of candidates){
   const key=request.station+":"+row.lot;
   already.set(key,(already.get(key)??0)+row.stems);
  }
  const points=stableOrigins(candidates.flatMap(item=>item.points));
  next.push({request,quantity,candidates,packedProof:points.reduce((n,row)=>n+row.length,0)});
 }
 return {through,totalLimit,allocated:used,visits:next,pending:waiting};
}
