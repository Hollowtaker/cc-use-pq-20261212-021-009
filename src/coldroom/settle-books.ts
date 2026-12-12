import {code,properties,size} from "../pack/limits.js";
import {stableOrigins,type Warehouse,type Origin} from "../pack/warehouse.js";
import {Custody} from "./custody.js";
import {bookingPlan} from "./schedule.js";

type Forecast=ReturnType<typeof bookingPlan>;
type Assigned={station:string;lot:string;species:string;slot:number;cutoff:number;assigned:number};
type Changed=Assigned & {physical:number;actual:number;reason:string;source:Origin[]};
type Prior={through:number;allocated:number;items:Assigned[]};

function existing(raw:unknown):Prior {
 const snapshot=properties(raw,["through","totalLimit","allocated","visits","pending"]);
 const through=size(snapshot.through,0,4_000_000_000,"prior inspection time");
 const limit=size(snapshot.totalLimit,1,300000,"prior truck capacity");
 const allocated=size(snapshot.allocated,0,limit,"prior assigned stems");
 if(!Array.isArray(snapshot.visits) || snapshot.visits.length>50 || !Array.isArray(snapshot.pending) ||
    snapshot.visits.length+snapshot.pending.length>50) throw new TypeError("invalid prior booking report");
 const history:Assigned[]=[];
 const windows=new Set<string>();
 let consumed=0;
 for(const event of snapshot.visits){
  const line=properties(event,["request","quantity","candidates","packedProof"]);
  const request=properties(line.request,["station","species","minimum","maximum","slot","cutoff"]);
  const station=code(request.station),species=code(request.species);
  const slot=size(request.slot,through,4_000_000_000,"invalid prior appointment time");
  const cutoff=size(request.cutoff,slot,4_000_000_000,"invalid prior closing time");
  const minimum=size(request.minimum,1,100000,"invalid prior booking minimum");
  const maximum=size(request.maximum,minimum,100000,"invalid prior booking maximum");
  const key=[station,species,slot].join(":");
  if(windows.has(key)) throw new TypeError("prior appointment repeats");
  windows.add(key);
  const quantity=size(line.quantity,minimum,maximum,"prior planned quantity");
  if(!Array.isArray(line.candidates) || !line.candidates.length || line.candidates.length>5000) {
   throw new TypeError("invalid prior booking parcels");
  }
  const seen=new Set<string>();
  let total=0;
  for(const candidate of line.candidates){
   const box=properties(candidate,["lot","stems","points","stock"]);
   const lot=code(box.lot);
   if(seen.has(lot)) throw new TypeError("lot is included twice in the same prior loading slot");
   seen.add(lot);
   const stock=size(box.stock,1,100000,"invalid prior lot balance");
   const assigned=size(box.stems,1,stock,"invalid prior parcel quantity");
   total+=assigned;
   if(total>quantity) throw new RangeError("prior parcels exceed booked quantity");
   history.push({station,lot,species,slot,cutoff,assigned});
  }
  if(total!==quantity) throw new RangeError("prior parcel count does not match booking");
  consumed+=total;
 }
 if(consumed!==allocated) throw new RangeError("actual prior bookings disagree with declared allocation");
 return {through,allocated,items:history};
}

export function checkAppointments(store:Warehouse,previous:Forecast|unknown,cutoff:number,maxEvidence:number){
 const old=existing(previous);
 size(cutoff,old.through,4_000_000_000,"current observation is earlier than original");
 size(maxEvidence,1,2*1024*1024,"recheck evidence capacity");
 const ledger=new Custody(store,cutoff);
 const verified:Changed[]=[];
 const pending:Changed[]=[];
 const assigned=new Map<string,number>();
 let spent=0;
 let kept=0;
 for(const visit of old.items){
  const row=ledger.trace(visit.lot);
  const now=row.available?row.locations.find(place=>place.bay===visit.station):null;
  const support=row.available?stableOrigins([...row.origin,...(now?.proof??[])]):[];
  const physical=support.reduce((n,point)=>n+point.length,0);
  const slot=visit.lot+":"+visit.station;
  const unclaimed=Math.max((now?.passed??0)-(assigned.get(slot)??0),0);
  const available=row.available && row.species===visit.species && row.latest>=visit.cutoff;
  const reason=!available?"promised flowers cannot meet the original grade, cut-off or origin"
    :visit.assigned>unclaimed?"station can no longer honor the original quantity"
    :spent+physical>maxEvidence?"proof not available within the recheck allowance":"confirmed";
  const result={...visit,physical,actual:unclaimed,reason,source:support};
  if(reason==="confirmed"){
   kept+=visit.assigned;
   spent+=physical;
   assigned.set(slot,(assigned.get(slot)??0)+visit.assigned);
   verified.push(result);
  }else pending.push(result);
 }
 return {cutoff,prior:old.through,allocated:old.allocated,kept,spent,verified,pending};
}
