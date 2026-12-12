import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {makeContainer,readBoxes,hash} from "../src/pack/directory.js";
import {cellBytes,headerBytes,boxLimit} from "../src/pack/limits.js";
import {intake,localReader,memoryReader,readList,readLocal,study} from "../src/pack/warehouse.js";
import {compareCatalogs,repackVerified,verifyReplacements} from "../src/pack/recovery.js";
import {inspectClaim,statusReport} from "../src/pack/exceptions.js";
import {crate,flowers,grade,moved} from "../examples/sale.js";

test("boxed compressed records can be read independently of plain boxes",()=>{
 const records=[flowers("LOT-A"),grade("G-1","LOT-A","START",100)];
 const plain=crate("PLAIN",records,false);
 const compressed=crate("HOT",records,true);
 const a=readBoxes(plain.bytes);
 const b=readBoxes(compressed.bytes);
 const extract=(x:typeof a)=>x.records.flatMap(row=>row.state==="decoded"?[row.material.toString("utf8")]:[]);
 assert.deepEqual(extract(a),extract(b));
 assert.equal(a.count,2);
 assert.equal(b.records[0].state,"decoded");
 assert.notEqual(plain.bytes.length,compressed.bytes.length);
});

test("one damaged body leaves its independently addressed neighbor readable",()=>{
 const input=crate("COLD",[flowers("LOT-A"),flowers("LOT-B"),flowers("LOT-C")]);
 const candidate=readBoxes(input.bytes).records[1];
 assert.ok(candidate.state==="decoded");
 const body=Buffer.from(input.bytes);
 body[candidate.descriptor.start+3]^=2;
 const outcome=readBoxes(body);
 assert.deepEqual(outcome.records.map(item=>item.state),["decoded","held","decoded"]);
 assert.equal(outcome.records[2].id,"BOX-3");
 assert.equal(outcome.records[1].id,"BOX-2");
 assert.deepEqual(study([{...input,bytes:body}]).documents.map(row=>row.document.id),["LOT-A","LOT-C"]);
});

test("only a complete directory can make a physical box claim",()=>{
 const packed=crate("BASE",[flowers("LOT-A"),flowers("LOT-B")]);
 const bytes=packed.bytes.subarray(0,headerBytes+cellBytes+4);
 assert.throws(()=>readBoxes(bytes),/directory was truncated/);
 const source=study([{...packed,bytes},crate("NEXT",[flowers("LOT-C")])]);
 assert.equal(source.documents[0].document.id,"LOT-C");
 assert.equal(source.exceptions[0].catalog,"BASE");
 assert.equal(source.exceptions[0].box,null);
});

test("a physical tail loss reports which independently indexed box is affected",()=>{
 const mixed=crate("NEXT",[flowers("LOT-A"),flowers("LOT-B")]);
 const complete=readBoxes(mixed.bytes);
 const partial=readBoxes(mixed.bytes.subarray(0,-4));
 assert.equal(complete.records[1].state,"decoded");
 assert.equal(partial.records[1].state,"held");
 assert.equal(partial.records[0].state,"decoded");
 if(partial.records[1].state!=="held") throw Error("expected damaged last box");
 assert.match(partial.records[1].reason,/unavailable/);
 assert.equal(partial.records[1].id,"BOX-2");
});

test("box intervals that overlap are both excluded even if one still decodes",()=>{
 const packet=crate("VOLUME",[flowers("LOT-A"),flowers("LOT-B"),flowers("LOT-C")]);
 const nested=Buffer.from(packet.bytes);
 const first=nested.readUInt32LE(headerBytes+16);
 nested.writeUInt32LE(first+1,headerBytes+cellBytes+16);
 const d=readBoxes(nested).records;
 assert.deepEqual(d.map(row=>row.state),["held","held","decoded"]);
 assert.ok(d[0].state==="held" && d[1].state==="held");
 assert.match(d[0].reason,/interval/);
 assert.match(d[1].reason,/interval/);
});

test("duplicate directory identifiers cannot stand in for different physical boxes",()=>{
 const raw=makeContainer([
  {id:"BOX-A",material:Buffer.from(JSON.stringify(flowers("LOT-A"))),compressed:false},
  {id:"BOX-A",material:Buffer.from(JSON.stringify(flowers("LOT-B"))),compressed:true},
  {id:"BOX-B",material:Buffer.from(JSON.stringify(flowers("LOT-C"))),compressed:false},
 ]);
 const read=readBoxes(raw).records;
 assert.deepEqual(read.map(row=>row.state),["held","held","decoded"]);
 assert.ok(read[0].state==="held");
 assert.match(read[0].reason,/ambiguous/);
 assert.equal(read[2].id,"BOX-B");
});

test("declared expansion caps cover both mutable directory claims and real stream output",()=>{
 const packed=crate("SOURCE",[flowers("LOT-A"),flowers("LOT-B")]);
 const copy=Buffer.from(packed.bytes);
 copy.writeUInt32LE(boxLimit+1,headerBytes+24);
 let scan=readBoxes(copy);
 assert.equal(scan.records[0].state,"held");
 assert.equal(scan.records[1].state,"decoded");
 copy.writeUInt32LE(7,headerBytes+24);
 scan=readBoxes(copy);
 assert.ok(scan.records[0].state==="held");
 assert.match(scan.records[0].reason,/expanded exactly/);
 const original=readBoxes(packed.bytes).records[0];
 assert.ok(original.state==="decoded");
 const result=readBoxes(packed.bytes,original.material.length);
 assert.deepEqual(result.records.map(row=>row.state),["decoded","held"]);
});

test("filesystem intake rejects changed material and validates named catalog pointers",async()=>{
 const path=await mkdtemp(join(tmpdir(),"crates-test-"));
 try{
  const parent=crate("FIRST",moved());
  const file=join(path,"case.crate"), manifest=join(path,"manifest.json");
  await writeFile(file,parent.bytes);
  await writeFile(manifest,JSON.stringify([{catalog:"FIRST",path:file}]));
  const links=await readList(manifest);
  const disk=await intake(links);
  assert.deepEqual(disk,study([parent]));
  const point=disk.documents[1].where;
  const bytes=await (await localReader(links))(point);
  assert.ok(bytes && hash(bytes)===point.checksum);
  await assert.rejects(readLocal(file,parent.bytes.length-1),/length/);
  await writeFile(file,Buffer.alloc(parent.bytes.length));
  assert.equal(await (await localReader(links))(point),null);
  await writeFile(manifest,JSON.stringify([links[0],links[0]]));
  await assert.rejects(readList(manifest),/repeated/);
 }finally{await rm(path,{recursive:true,force:true});}
});

test("repacking reports held boxes and only gives output when full contents fit",()=>{
 const inputs=crate("STOCK",[flowers("LOT-A"),{bad:56},flowers("LOT-B")]);
 const action=repackVerified(inputs.bytes,60_000,"plain");
 assert.ok(action.written);
 assert.deepEqual(action.boxes,["BOX-1","BOX-3"]);
 assert.equal(action.held.length,1);
 const copy=study([{catalog:"COPY",bytes:action.bytes}]);
 assert.deepEqual(copy.documents.map(x=>x.document.id),["LOT-A","LOT-B"]);
 const short=repackVerified(inputs.bytes,action.bytes.length-1,"plain");
 assert.ok(!short.written);
 assert.match(short.reason,/capacity/);
});

test("replacement differs physically even for the same verified source record",async()=>{
 const original=crate("OLD",[flowers("LOT-A"),grade("G-1","LOT-A","START",100)],false);
 const replacement=crate("NEXT",[flowers("LOT-A"),grade("G-1","LOT-A","START",85),flowers("LOT-B")],true);
 const before=study([original]);
 const compared=await verifyReplacements(before,[replacement],"OLD",3000);
 assert.equal(compared.matched.length,1);
 assert.equal(compared.pending.length,1);
 assert.equal(compared.matched[0].relocated,true);
 assert.equal(compared.matched[0].replacement.catalog,"NEXT");
 const short=await verifyReplacements(before,[replacement],"OLD",compared.physicalBytes-1);
 assert.equal(short.matched.length,0);
 assert.ok(short.pending.every(row=>row.cause.length));
 const changes=compareCatalogs([original],[replacement],30,6000);
 assert.deepEqual(changes.outcome.map(row=>[row.lot,row.before,row.now]),[["LOT-A",100,85],["LOT-B",null,0]]);
});

test("catalog claim surfaces semantic reports without hiding distinct copies",async()=>{
 const original=crate("ORIGINAL",[flowers("LOT-A")]);
 const contested=crate("REVISED",[flowers("LOT-A",90)]);
 const checked=study([contested,original]);
 const claim=inspectClaim(checked,"ORIGINAL","BOX-1",12);
 assert.equal(claim.details.length,1);
 assert.equal(claim.count,1);
 assert.equal(claim.otherCatalogs[0].catalog,"REVISED");
 const health=statusReport(checked,25,3);
 assert.equal(health.unassignedCount,1);
 assert.equal(health.listing[0].suspects.length,1);
 const data=await memoryReader([original,contested])(claim.details[0].exact);
 assert.ok(data && hash(data)===claim.details[0].exact.checksum);
});
