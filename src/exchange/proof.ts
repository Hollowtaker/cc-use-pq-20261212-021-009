import {createHash} from "node:crypto";
import {code,properties,size} from "../pack/limits.js";
import {origin,originKey,stableOrigins,type Observed,type Origin,type Warehouse} from "../pack/warehouse.js";
import {decodeDocument} from "../coldroom/documents.js";
import {Custody} from "../coldroom/custody.js";

export type Portable={location:Origin;bytes:string};
export type Read=(where:Origin)=>Promise<Buffer|null>;
export const maxMaterial=2*1024*1024;
const maxReferences=4800;

type Query={lot:string;bay:string;minimum:number;at:number;budget:number};
type Summary={lot:string;bay:string;pieces:number;actual:string|null;species:string;cutoff:number};
type Packet={type:"COLD-BAY-1";summary:Summary;query:Query;material:Portable[];packedBytes:number;physicalBytes:number};

function sha(raw:Buffer) { return createHash("sha256").update(raw).digest("hex"); }
function request(value:unknown):Query {
 const row=properties(value,["lot","bay","minimum","at","budget"]);
 return {lot:code(row.lot),bay:code(row.bay),minimum:size(row.minimum,1,100000,"minimum shipment stems"),
   at:size(row.at,0,4_000_000_000,"handoff deadline"),budget:size(row.budget,1,maxMaterial,"handoff evidence allowance")};
}

function reading(store:Pick<Warehouse,"documents">,query:Query) {
 const result=new Custody(store,query.at).trace(query.lot);
 if (!result.available) return {ok:false as const,reason:result.cause};
 const selected=result.locations.find(row=>row.bay===query.bay);
 if (!selected || selected.passed<query.minimum) return {ok:false as const,reason:"cold room does not hold the requested graded amount"};
 return {ok:true as const,summary:{lot:query.lot,bay:query.bay,pieces:selected.passed,actual:selected.actual,
   species:result.species,cutoff:query.at}};
}

function select(store:Pick<Warehouse,"documents">,query:Query) {
 const subset=store.documents.filter(({document:d})=>(d.kind==="lot" ? d.id : d.lot)===query.lot
   && (d.kind==="lot" ? d.arrival : d.at)<=query.at);
 return stableOrigins(subset.map(row=>row.where));
}

export async function issueHandoff(store:Warehouse,input:unknown,read:Read) {
 const query=request(input);
 const finding=reading(store,query);
 if (!finding.ok) return {released:false as const,reason:finding.reason};
 const range=select(store,query);
 const packedBytes=range.reduce((n,row)=>n+row.length,0);
 if (packedBytes>query.budget || range.length>maxReferences) {
  return {released:false as const,reason:"physical catalog evidence exceeds allowance",packedBytes};
 }
 const material:Portable[]=[];
 let physicalBytes=0;
 for (const where of range) {
  const contents=await read(where);
  if (!contents || sha(contents)!==where.checksum) {
   return {released:false as const,reason:"expanded original could not be recovered",where};
  }
  physicalBytes+=contents.length;
  if (physicalBytes>query.budget) {
   return {released:false as const,reason:"portable evidence exceeds allowance",physicalBytes};
  }
  material.push({location:where,bytes:contents.toString("base64")});
 }
 const packet:Packet={type:"COLD-BAY-1",summary:finding.summary,query,material,packedBytes,physicalBytes};
 const sealed={...packet,digest:sha(Buffer.from(JSON.stringify(packet)))};
 readHandoff(sealed);
 return {released:true as const,proof:sealed};
}

function parse(cell:unknown,remaining:number) {
 const input=properties(cell,["location","bytes"]);
 const location=origin(input.location);
 if (typeof input.bytes!=="string" || input.bytes.length>Math.ceil(Math.min(256*1024,remaining)/3)*4) {
  throw new RangeError("expanded payload does not fit its parcel");
 }
 const content=Buffer.from(input.bytes,"base64");
 if (content.toString("base64")!==input.bytes || content.length>remaining || sha(content)!==location.checksum) {
  throw new RangeError("standalone crate material does not match source");
 }
 return {location,content,encoded:input.bytes};
}

export function readHandoff(raw:unknown) {
 const input=properties(raw,["type","summary","query","material","packedBytes","physicalBytes","digest"]);
 if (input.type!=="COLD-BAY-1" || !Array.isArray(input.material) || input.material.length===0 ||
      input.material.length>maxReferences) throw new TypeError("invalid handoff packet format");
 const query=request(input.query);
 const packed=size(input.packedBytes,1,query.budget,"unsupported packed byte count");
 const physical=size(input.physicalBytes,1,query.budget,"unsupported portable byte count");
 let used=0, recovered=0;
 const documents:Observed[]=[];
 const ordered:Origin[]=[];
 const seen=new Set<string>();
 const material:Portable[]=[];
 for (const cell of input.material) {
  const {location,content,encoded}=parse(cell,physical-recovered);
  const key=originKey(location);
  if (seen.has(key)) throw new RangeError("portable evidence repeats");
  seen.add(key);
  used+=location.length; recovered+=content.length;
  if (used>packed) throw new RangeError("packet contains more material than marked");
  const document=decodeDocument(content);
  if ((document.kind==="lot" ? document.id : document.lot)!==query.lot ||
      (document.kind==="lot" ? document.arrival : document.at)>query.at) {
   throw new RangeError("handoff claims unrelated or unavailable support");
  }
  documents.push({document,where:location});
  ordered.push(location);
  material.push({location,bytes:encoded});
 }
 if (used!==packed || recovered!==physical || JSON.stringify(stableOrigins(ordered))!==JSON.stringify(ordered)) {
  throw new RangeError("handoff source ordering or byte total differs");
 }
 const finding=reading({documents},query);
 if (!finding.ok || JSON.stringify(finding.summary)!==JSON.stringify(input.summary)) {
  throw new RangeError("handoff cannot reproduce the issue decision");
 }
 const result:Packet={type:input.type,summary:finding.summary,query,material,packedBytes:packed,physicalBytes:physical};
 if (input.digest!==sha(Buffer.from(JSON.stringify(result)))) throw new RangeError("handoff checksum differs");
 return {query,summary:finding.summary,packed,physical,ordered};
}

export async function auditProof(raw:unknown,read:Read) {
 const result=readHandoff(raw);
 const absent=[];
 for (const where of result.ordered) {
  const bytes=await read(where);
  if (!bytes || sha(bytes)!==where.checksum) absent.push(where);
 }
 return {result:result.summary,packed:result.packed,physical:result.physical,matching:absent.length===0,absent};
}
