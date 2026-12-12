import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Custody} from "../src/coldroom/custody.js";
import {intake,localReader,readList} from "../src/pack/warehouse.js";
import {auditProof,issueHandoff,readHandoff} from "../src/exchange/proof.js";
import {getHandoff,putHandoff} from "../src/exchange/cabinet.js";
import {crate,moved} from "./sale.js";

const dir=await mkdtemp(join(tmpdir(),"flower-cabinet-"));
try{
 const rows=moved();
 const home=crate("START-A",rows.slice(0,4),false);
 const incoming=crate("OTHER-A",rows.slice(4),true);
 const first=join(dir,"home.cbox"),second=join(dir,"incoming.cbox");
 const index=join(dir,"manifest.json");
 await writeFile(first,home.bytes);
 await writeFile(second,incoming.bytes.subarray(0,-5));
 await writeFile(index,JSON.stringify([{catalog:incoming.catalog,path:second},{catalog:home.catalog,path:first}]));
 const links=await readList(index);
 const initial=await intake(links);
 assert.equal(initial.exceptions.length,1);
 const expired=new Custody(initial,40).trace("LOT-A");
 assert.ok(expired.available);
 assert.equal(expired.locations.find(row=>row.bay==="START")?.passed,0);
 assert.equal(expired.locations.find(row=>row.bay==="CHILL")?.passed,30);
 const known=await issueHandoff(initial,{lot:"LOT-A",bay:"CHILL",minimum:30,at:40,budget:8192},await localReader(links));
 assert.ok(known.released);
 const frozen=join(dir,"issued.json");
 await putHandoff(frozen,known.proof);
 await writeFile(second,incoming.bytes);
 const next=await intake(await readList(index));
 assert.equal(next.exceptions.length,0);
 const current=new Custody(next,45).trace("LOT-A");
 assert.ok(current.available);
 assert.deepEqual(current.locations.map(row=>[row.bay,row.passed]),[["CHILL",30],["START",40]]);
 const prior=await getHandoff(frozen);
 assert.equal(prior.decision.summary.pieces,30);
 assert.equal((await auditProof(prior.complete,await localReader(links))).matching,true);
 const small=await issueHandoff(initial,{lot:"LOT-A",bay:"CHILL",minimum:30,at:40,budget:known.proof.physicalBytes-1},await localReader(links));
 assert.equal(small.released,false);
 console.log(JSON.stringify({earlier:expired.locations.map(row=>[row.bay,row.passed]),confirmed:readHandoff(known.proof).summary,
  restored:current.locations.map(row=>[row.bay,row.passed]),physical:known.proof.physicalBytes}));
}finally{await rm(dir,{recursive:true,force:true});}
