import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { boxLimit, cellBytes, code, format, headerBytes, maxBoxes, packedLimit, size, unpackedBudget } from "./limits.js";

export type Descriptor={id:string;start:number;length:number;expanded:number;digest:string;codec:string};
export type Report={id:string;path:number;state:"decoded";material:Buffer;descriptor:Descriptor}
  | {id:string|null;path:number;state:"held";reason:string;descriptor?:Descriptor};

export function hash(value:Uint8Array) { return createHash("sha256").update(value).digest("hex"); }

function id(cell:Buffer) {
  const last=cell.indexOf(0);
  if (last<2 || last>15 || !cell.subarray(last).every(byte=>byte===0)) throw new TypeError("invalid directory box label");
  return code(cell.subarray(0,last).toString("latin1"));
}

function table(bytes:Buffer) {
  if (bytes.length<headerBytes || !bytes.subarray(0,4).equals(format)) throw new RangeError("unrecognized container header");
  const count=size(bytes.readUInt16LE(4),1,maxBoxes,"container directory count outside limit");
  const last=headerBytes+count*cellBytes;
  if (bytes.readUInt16LE(6)!==cellBytes || bytes.readUInt32LE(8)!==last) throw new RangeError("inconsistent container directory geometry");
  if (last>bytes.length) throw new RangeError("container directory was truncated");
  return {count,last};
}

function cell(bytes:Buffer,number:number,lower:number):Descriptor {
  const index=headerBytes+number*cellBytes;
  const key=id(bytes.subarray(index,index+16));
  const start=size(bytes.readUInt32LE(index+16),lower,bytes.length,"crate starts outside packed data");
  const length=size(bytes.readUInt32LE(index+20),1,boxLimit+2048,"invalid packed box size");
  const expanded=size(bytes.readUInt32LE(index+24),1,boxLimit,"crate expansion length exceeds the allowance");
  if (bytes[index+28]>1 || bytes.subarray(index+29,index+32).some(byte=>byte!==0)) {
    throw new RangeError("unknown box representation in directory");
  }
  return {id:key,start,length,expanded,codec:bytes[index+28]===0?"plain":"deflate",
    digest:bytes.subarray(index+32,index+64).toString("hex")};
}

function overlapping(input:{number:number;value:Descriptor}[]) {
  const result=new Set<number>();
  const ordered=[...input].sort((a,b)=>a.value.start-b.value.start || a.number-b.number);
  let covering: typeof input[number] | null=null;
  let boundary=0;
  for (const current of ordered) {
    const {start,length}=current.value;
    if (covering && start<boundary) {
      result.add(covering.number);
      result.add(current.number);
    }
    if (start+length>boundary) {
      covering=current;
      boundary=start+length;
    }
  }
  return result;
}

function decompress(bytes:Buffer, descriptor:Descriptor) {
  const packed=bytes.subarray(descriptor.start,descriptor.start+descriptor.length);
  if (descriptor.codec==="plain") return packed;
  const stream=inflateRawSync(packed,{maxOutputLength:descriptor.expanded,info:true}) as unknown as
    {buffer:Buffer;engine:{bytesWritten:number}};
  if (stream.engine.bytesWritten!==packed.length) throw new RangeError("compressed crate has unused trailing content");
  return stream.buffer;
}

export function readBoxes(bytes:Buffer, allowed=unpackedBudget) {
  size(bytes.length,0,packedLimit,"packed container exceeds its allowance");
  size(allowed,1,unpackedBudget,"total expansion allowance exceeded");
  const {count,last}=table(bytes);
  const descriptors:{number:number;value:Descriptor}[]=[];
  const results=new Map<number,Report>();
  for (let i=0;i<count;i++){
    try {
      descriptors.push({number:i,value:cell(bytes,i,last)});
    } catch(error) {
      if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
      results.set(i,{id:null,path:i,state:"held",reason:error.message});
    }
  }
  const names=new Map<string,number>();
  for (const {value} of descriptors) names.set(value.id,(names.get(value.id)??0)+1);
  const intersections=overlapping(descriptors);
  let expanded=0;
  for (const {number,value} of descriptors) {
    const hold=(reason:string)=>results.set(number,{id:value.id,path:number,state:"held",reason,descriptor:value});
    if (names.get(value.id)!==1) { hold("directory label is ambiguous"); continue; }
    if (intersections.has(number)) { hold("directory box claims another box interval"); continue; }
    if (value.start+value.length>bytes.length) { hold("end of packed box is unavailable"); continue; }
    if (expanded+value.expanded>allowed) { hold("total expansion allowance exhausted"); continue; }
    let material:Buffer;
    try {
      expanded+=value.expanded;
      material=decompress(bytes,value);
    } catch(error) {
      if (!(error instanceof Error)) throw error;
      hold("packed box could not be expanded exactly");
      continue;
    }
    if (material.length!==value.expanded || hash(material)!==value.digest) {
      hold("expanded box does not match the directory declaration");
      continue;
    }
    results.set(number,{id:value.id,path:number,state:"decoded",material,descriptor:value});
  }
  return {count,expanded,records:[...results.values()].sort((a,b)=>a.path-b.path)};
}

export function makeContainer(records:{id:string;material:Buffer;compressed:boolean}[]) {
  const count=size(records.length,1,maxBoxes,"container record count is invalid");
  const start=headerBytes+count*cellBytes;
  const directory=Buffer.alloc(start);
  format.copy(directory);
  directory.writeUInt16LE(count,4);
  directory.writeUInt16LE(cellBytes,6);
  directory.writeUInt32LE(start,8);
  let offset=start;
  const stored:Buffer[]=[directory];
  for (const [index,record] of records.entries()) {
    const at=headerBytes+index*cellBytes;
    const key=code(record.id);
    size(key.length,2,15,"box name exceeds the directory field");
    directory.write(key,at,16,"ascii");
    const expanded=size(record.material.length,1,boxLimit,"crate material exceeds allowance");
    const data=record.compressed ? deflateRawSync(record.material) : record.material;
    size(offset+data.length,1,packedLimit,"container exceeds packed allowance");
    directory.writeUInt32LE(offset,at+16);
    directory.writeUInt32LE(data.length,at+20);
    directory.writeUInt32LE(expanded,at+24);
    directory[at+28]=Number(record.compressed);
    Buffer.from(hash(record.material),"hex").copy(directory,at+32);
    stored.push(data);
    offset+=data.length;
  }
  return Buffer.concat(stored,offset);
}
