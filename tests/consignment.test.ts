import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readdir,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {hash} from "../src/pack/directory.js";
import {memoryReader,study} from "../src/pack/warehouse.js";
import {auditProof,issueHandoff,readHandoff} from "../src/exchange/proof.js";
import {getHandoff,putHandoff,compareCabinet} from "../src/exchange/cabinet.js";
import {inspectConsignment,packConsignment} from "../src/exchange/consignment.js";
import {receiptIndex,reconsiderHandoff} from "../src/exchange/consolidate.js";
import {crate,flowers,grade,moved} from "../examples/sale.js";

const query={lot:"LOT-A",bay:"CHILL",minimum:30,at:40,budget:24_000};
const request=(office:string,quantity:number)=>({office,lot:"LOT-A",bay:"CHILL",quantity,allowance:24_000});
function fixtures(){
 const files=[crate("DAY-A",moved())];
 return {files,state:study(files),read:memoryReader(files)};
}

test("a complete release covers the correct receiving station and verified quantity",async()=>{
 const data=fixtures();
 const result=await issueHandoff(data.state,query,data.read);
 assert.ok(result.released);
 const checked=readHandoff(result.proof);
 assert.equal(checked.summary.lot,"LOT-A");
 assert.equal(checked.summary.bay,"CHILL");
 assert.equal(checked.summary.pieces,30);
 assert.equal(checked.summary.actual,"A");
 assert.equal(checked.ordered.length,7);
 assert.equal(checked.packed,checked.ordered.reduce((n,row)=>n+row.length,0));
 assert.ok(checked.physical>checked.packed);
});

test("a completed business decision may cross the real expanded proof allowance",async()=>{
 const data=fixtures();
 const result=await issueHandoff(data.state,query,data.read);
 assert.ok(result.released);
 const bound=result.proof.physicalBytes;
 const accepted=await issueHandoff(data.state,{...query,budget:bound},data.read);
 const withheld=await issueHandoff(data.state,{...query,budget:bound-1},data.read);
 assert.ok(accepted.released);
 assert.equal(accepted.proof.physicalBytes,bound);
 assert.ok(!withheld.released);
 assert.match(withheld.reason,/portable evidence/);
});

test("evidence located in a compacted replacement cannot silently overwrite historical proof",async()=>{
 const {state,read}=fixtures();
 const first=await issueHandoff(state,query,read);
 assert.ok(first.released);
 const movedCatalog=[crate("OTHER",moved())];
 const current=await reconsiderHandoff(study(movedCatalog),first.proof,{at:42,minimum:18,budget:20_000,bay:"CHILL"},memoryReader(movedCatalog));
 assert.ok(current.arrived);
 assert.equal(current.original.pieces,30);
 assert.equal(current.current.pieces,30);
 assert.equal(current.verifiedOld.length,0);
 assert.equal(current.absentOld.length,7);
 assert.equal(current.extra[0].catalog,"OTHER");
 assert.equal(readHandoff(first.proof).ordered[0].catalog,"DAY-A");
});

test("absence of current source is distinguishable from a corrupt portable receipt",async()=>{
 const {state,read}=fixtures();
 const first=await issueHandoff(state,query,read);
 assert.ok(first.released);
 const checked=await auditProof(first.proof,async()=>null);
 assert.equal(checked.matching,false);
 assert.equal(checked.absent.length,7);
 assert.equal(checked.result.pieces,30);
 assert.throws(()=>readHandoff({...first.proof,digest:"different"}),/checksum/);
});

test("rewriting a declared lot, time or byte total cannot certify another outcome",async()=>{
 const {state,read}=fixtures();
 const first=await issueHandoff(state,query,read);
 assert.ok(first.released);
 const f=first.proof;
 const fake={...f,query:{...f.query,lot:"LOT-Z"}};
 assert.throws(()=>readHandoff(fake),/unrelated/);
 assert.throws(()=>readHandoff({...f,query:{...f.query,at:20}}),/unavailable/);
 assert.throws(()=>readHandoff({...f,physicalBytes:f.physicalBytes+1}),/total differs/);
 const bad={...f,material:[f.material[0],...f.material.slice(0,-1)]};
 assert.throws(()=>readHandoff(bad),/repeats/);
});

test("past cold-room checkout cannot use grade obtained after observation window",async()=>{
 const {state,read}=fixtures();
 const early=await issueHandoff(state,{...query,at:29},read);
 const later=await issueHandoff(state,{...query,at:31},read);
 assert.ok(!early.released);
 assert.match(early.reason,/graded amount/);
 assert.ok(later.released);
 assert.equal(later.proof.summary.cutoff,31);
 assert.equal(later.proof.summary.pieces,30);
 assert.ok(readHandoff(later.proof).ordered.length>=6);
});

test("consignment cannot promise the same remaining flowers to two offices",async()=>{
 const {state,read}=fixtures();
 const result=await packConsignment(state,[request("OFFICE-A",22),request("OFFICE-B",15)],40,150_000,read);
 assert.equal(result.cargo.length,1);
 assert.equal(result.pending.length,1);
 assert.equal(result.cargo[0].assignment,22);
 assert.equal(inspectConsignment(result,"OFFICE-A").received,22);
 assert.equal(inspectConsignment(result,"OFFICE-B").received,0);
 assert.match(inspectConsignment(result,"OFFICE-B").pending[0].reason,/graded amount/);
});

test("separate offices share a verified available lot only within counted quantity",async()=>{
 const {state,read}=fixtures();
 const result=await packConsignment(state,[request("OFFICE-A",16),request("OFFICE-B",14)],40,150_000,read);
 assert.equal(result.cargo.length,2);
 assert.equal(inspectConsignment(result,"OFFICE-B").received,14);
 assert.equal(result.cargo[1].proof.query.minimum,30);
 const {digest:_stamp,...body}=result;
 const altered={...body,cargo:[...body.cargo.slice(0,1),{...body.cargo[1],assignment:15}]};
 const stamped={...altered,digest:hash(Buffer.from(JSON.stringify(altered)))};
 assert.throws(()=>inspectConsignment(stamped,"OFFICE-B"),/more than once/);
 const tight=await packConsignment(state,[request("OFFICE-A",16),request("OFFICE-B",14)],40,result.consumed-1,read);
 assert.equal(tight.cargo.length,1);
 assert.equal(tight.pending[0].office,"OFFICE-B");
});

test("cabinet installation leaves the validated historical record intact",async()=>{
 const {state,read}=fixtures();
 const first=await issueHandoff(state,query,read);
 const second=await issueHandoff(state,{...query,at:42},read);
 assert.ok(first.released&&second.released);
 const folder=await mkdtemp(join(tmpdir(),"cold-cabinet-"));
 try{
  const path=join(folder,"issued.json"), next=join(folder,"next.json");
  const saved=await putHandoff(path,first.proof);
  await putHandoff(next,second.proof);
  assert.equal(saved.quantity,30);
  assert.equal((await getHandoff(path)).decision.summary.cutoff,40);
  await assert.rejects(putHandoff(path,second.proof),{code:"EEXIST"});
  assert.deepEqual((await readdir(folder)).sort(),["issued.json","next.json"]);
  const from=await compareCabinet([next,path],"LOT-A",40);
  assert.equal(from.qualified.length,1);
  assert.equal(from.qualified[0].time,40);
  assert.equal(from.unrelated.length,1);
  await writeFile(path,JSON.stringify({...first.proof,digest:"invalid"}));
  await assert.rejects(getHandoff(path),/checksum/);
 }finally{await rm(folder,{recursive:true,force:true});}
});

test("receipt summaries retain history and omit only explicitly later or invalid vouchers",async()=>{
 const {state,read}=fixtures();
 const a=await issueHandoff(state,query,read);
 const b=await issueHandoff(state,{...query,at:42},read);
 const c=await issueHandoff(state,{...query,at:44},read);
 assert.ok(a.released&&b.released&&c.released);
 const index=receiptIndex([c.proof,a.proof,b.proof,{wrong:true}],43,20);
 assert.equal(index.data[0].visitCount,2);
 assert.equal(index.data[0].oldest,40);
 assert.equal(index.data[0].latest,42);
 assert.equal(index.data[0].uniquePacked,a.proof.packedBytes);
 assert.equal(index.data[0].storedPacked,a.proof.packedBytes+b.proof.packedBytes);
 assert.deepEqual(index.later,[0]);
 assert.equal(index.invalid[0].index,3);
});

test("unrelated lots do not increase the independent proof size",async()=>{
 const {state,read}=fixtures();
 const first=await issueHandoff(state,query,read);
 const from=[crate("DAY-A",moved()),crate("FRESH-B",[flowers("LOT-B",35),grade("G-1","LOT-B","START",35)])];
 const release=await issueHandoff(study(from),query,memoryReader(from));
 assert.ok(first.released && release.released);
 assert.equal(first.proof.physicalBytes,release.proof.physicalBytes);
 assert.equal(first.proof.digest,release.proof.digest);
});

test("a changed grade at the same station can prevent reissue while old certificate remains readable",async()=>{
 const {state,read}=fixtures();
 const original=await issueHandoff(state,query,read);
 assert.ok(original.released);
 const revised=crate("RERATE",[grade("G-LATE","LOT-A","CHILL",30,42,"C")]);
 const inputs=[crate("DAY-A",moved()),revised];
 const result=await reconsiderHandoff(study(inputs),original.proof,{bay:"CHILL",at:42,budget:18_000,minimum:30},memoryReader(inputs));
 assert.ok(!result.arrived);
 assert.match(result.reason,/graded amount/);
 assert.equal(result.verifiedOld.length,7);
 assert.equal(result.absentOld.length,0);
 assert.equal(result.original.actual,"A");
});
