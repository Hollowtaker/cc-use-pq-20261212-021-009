import {open} from "node:fs/promises";
import {readBoxes,type Descriptor} from "./directory.js";
import {boxLimit,code,packedLimit,properties,size,unpackedBudget} from "./limits.js";
import {decodeDocument,type Document} from "../coldroom/documents.js";

export type Origin={catalog:string;physical:number;box:string;start:number;length:number;checksum:string};
export type Observed={document:Document;where:Origin};
export type Exception={catalog:string;box:string|null;physical:number|null;cause:string};
export type Warehouse={documents:Observed[];exceptions:Exception[];catalogs:{name:string;size:number;boxes:number;expanded:number}[]};
export type Pallet={catalog:string;bytes:Buffer};
export type Link={catalog:string;path:string};

function safeName(name:unknown) { return code(name); }

function defaultWarehouse():Warehouse {
 return {documents:[],exceptions:[],catalogs:[]};
}

export function originKey(item:Origin) {
 return [item.catalog,item.physical,item.box,item.start,item.length,item.checksum].join(":");
}

export function origin(raw:unknown):Origin {
 const row=properties(raw,["catalog","physical","box","start","length","checksum"]);
 const start=size(row.start,0,packedLimit-1,"wrong source beginning");
 const length=size(row.length,1,Math.min(packedLimit-start,boxLimit+2048),"wrong source length");
 if (typeof row.checksum!=="string" || !/^[a-f0-9]{64}$/.test(row.checksum)) throw new TypeError("wrong source checksum");
 return {catalog:safeName(row.catalog),physical:size(row.physical,0,699,"wrong box index"),
  box:code(row.box),start,length,checksum:row.checksum};
}

export function stableOrigins(origins:Iterable<Origin>) {
 const map=new Map<string,Origin>();
 for (const physical of origins) map.set(originKey(physical),physical);
 return [...map.values()].sort((a,b)=>a.catalog.localeCompare(b.catalog,"en") || a.physical-b.physical ||
  a.box.localeCompare(b.box,"en") || a.start-b.start || a.length-b.length || a.checksum.localeCompare(b.checksum,"en"));
}

function spot(catalog:string,physical:number,descriptor:Descriptor):Origin {
 return {catalog,physical,box:descriptor.id,start:descriptor.start,length:descriptor.length,checksum:descriptor.digest};
}

function order<T extends {catalog:string}>(items:T[]) {
 size(items.length,1,18,"catalog count outside allowance");
 const names=items.map(row=>safeName(row.catalog));
 if (new Set(names).size!==names.length) throw new TypeError("catalog name repeated");
 return [...items].sort((a,b)=>a.catalog.localeCompare(b.catalog,"en"));
}

export function study(items:Pallet[], expandedBudget=unpackedBudget) {
 const list=order(items);
 size(list.reduce((n,row)=>n+row.bytes.length,0),1,18*1024*1024,"packed group exceeds allowance");
 const storage=defaultWarehouse();
 let available=size(expandedBudget,1,unpackedBudget,"invalid expansion cap");
 for (const {catalog,bytes} of list) {
  if (available===0) {
   storage.exceptions.push({catalog,box:null,physical:null,cause:"group expansion allowance exhausted"});
   continue;
  }
  let display;
  try { display=readBoxes(bytes,available); }
  catch(error) {
   if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
   storage.exceptions.push({catalog,box:null,physical:null,cause:error.message});
   continue;
  }
  available-=display.expanded;
  storage.catalogs.push({name:catalog,size:bytes.length,boxes:display.count,expanded:display.expanded});
  for (const item of display.records) {
   if (item.state==="held") {
    storage.exceptions.push({catalog,box:item.id,physical:item.path,cause:item.reason});
    continue;
   }
   try {
    const document=decodeDocument(item.material);
    storage.documents.push({document,where:spot(catalog,item.path,item.descriptor)});
   } catch(error) {
    if (!(error instanceof SyntaxError || error instanceof RangeError || error instanceof TypeError)) throw error;
    storage.exceptions.push({catalog,box:item.id,physical:item.path,cause:error.message});
   }
  }
 }
 return storage;
}

export async function readLocal(path:string,maximum:number) {
 const file=await open(path,"r");
 try {
  const initial=await file.stat();
  if (!initial.isFile() || initial.size>maximum) throw new RangeError("offline file length exceeds allowance");
  const bytes=Buffer.alloc(initial.size+1);
  let read=0;
  while (read<bytes.length) {
   const {bytesRead}=await file.read(bytes,read,bytes.length-read,read);
   if (!bytesRead) break;
   read+=bytesRead;
  }
  const settled=await file.stat();
  if (read!==initial.size || initial.mtimeMs!==settled.mtimeMs || initial.ctimeMs!==settled.ctimeMs) {
   throw new Error("offline file changed during reading");
  }
  return bytes.subarray(0,read);
 } finally { await file.close(); }
}

export async function readList(path:string) {
 const raw=await readLocal(path,64*1024);
 const cells:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw));
 if (!Array.isArray(cells)) throw new TypeError("crate manifest must be an array");
 return order(cells.map(item=>{
  const row=properties(item,["catalog","path"]);
  if (typeof row.path!=="string" || !row.path || row.path.includes("\0")) throw new TypeError("invalid local catalog path");
  return {catalog:safeName(row.catalog),path:row.path};
 }));
}

export async function intake(links:Link[],maximum=unpackedBudget) {
 const inputs:Pallet[]=[];
 let sum=0;
 for (const row of order(links)) {
  const bytes=await readLocal(row.path,packedLimit);
  sum+=bytes.length;
  size(sum,0,18*1024*1024,"stored catalog group too large");
  inputs.push({catalog:row.catalog,bytes});
 }
 return study(inputs,maximum);
}

export async function localReader(links:Link[], maximum=unpackedBudget) {
 const sources=new Map<string,Map<string,Buffer>>();
 let available=size(maximum,1,unpackedBudget,"reader expansion allowance");
 let consumed=0;
 for (const link of order(links)) {
  const bytes=await readLocal(link.path,packedLimit);
  consumed+=bytes.length;
  size(consumed,1,18*1024*1024,"live packed group exceeds allowance");
  if (available===0) continue;
  let decoded;
  try { decoded=readBoxes(bytes,available); }
  catch(error) {
   if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
   continue;
  }
  available-=decoded.expanded;
  const bucket=new Map<string,Buffer>();
  for (const entry of decoded.records) {
   if(entry.state!=="decoded") continue;
   const where=spot(link.catalog,entry.path,entry.descriptor);
   bucket.set(originKey(where),Buffer.from(entry.material));
  }
  sources.set(link.catalog,bucket);
 }
 return async (where:Origin)=>sources.get(where.catalog)?.get(originKey(where))??null;
}

export function memoryReader(items:Pallet[], maximum=unpackedBudget) {
 const locations=new Map<string,Buffer>();
 let available=size(maximum,1,unpackedBudget,"reader expansion allowance");
 let used=0;
 for (const value of order(items)) {
  used+=value.bytes.length;
  size(used,1,18*1024*1024,"stored catalog group too large");
  if(available===0) continue;
  let result;
  try { result=readBoxes(value.bytes,available); }
  catch(error) {
   if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
   continue;
  }
  available-=result.expanded;
  for (const item of result.records) {
   if (item.state==="decoded") locations.set(originKey(spot(value.catalog,item.path,item.descriptor)),item.material);
  }
 }
 return async (where:Origin)=>locations.get(originKey(where))??null;
}
