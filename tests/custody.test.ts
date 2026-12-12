import test from "node:test";
import assert from "node:assert/strict";
import {memoryReader,study} from "../src/pack/warehouse.js";
import {Custody} from "../src/coldroom/custody.js";
import {auctionReadiness,inventory,lostCabinet} from "../src/coldroom/board.js";
import {bookingPlan} from "../src/coldroom/schedule.js";
import {gradeDrift,history,movementClaims} from "../src/coldroom/inspection.js";
import {panelSpread,reviewSampling} from "../src/coldroom/review-grade.js";
import {checkAppointments} from "../src/coldroom/settle-books.js";
import {crate,flowers,grade,moved,move,witness} from "../examples/sale.js";

const storage=(rows:unknown[])=>study([crate("TALLY",rows)]);
function trace(rows:unknown[],at:number,lot="LOT-A"){return new Custody(storage(rows),at).trace(lot);}

test("joint acceptance moves exactly independently recorded stems",()=>{
 const all=moved();
 const later=trace(all,40);
 assert.ok(later.available);
 assert.deepEqual(later.locations.map(row=>[row.bay,row.count,row.passed]),[["CHILL",60,30],["START",40,40]]);
 assert.equal(later.events[0].pieces,60);
 assert.equal(later.events[0].proof.length,3);
 assert.equal(later.origin.length,6);
 const early=trace(all,25);
 assert.ok(early.available);
 assert.deepEqual(early.locations.map(row=>row.bay),["START"]);
 assert.equal(early.availableStems,100);
});

test("movements lacking one confirmation keep the original cold-room allocation",()=>{
 const all=moved();
 all.splice(4,1);
 const view=trace(all,40);
 assert.ok(view.available);
 assert.equal(view.events.length,0);
 assert.equal(view.locations[0].bay,"START");
 assert.equal(view.locations[0].count,100);
 assert.ok(view.issues.some(issue=>/missing independent/.test(issue.reason)));
});

test("independent witnesses that disagree cannot move partial stock automatically",()=>{
 const action=move("TR-1","LOT-A",100);
 const rows=[flowers("LOT-A"),grade("G-A","LOT-A","START",100),action,
  witness("WIT-1",action,"release",75),witness("WIT-2",action,"accept",80)];
 const result=trace(rows,50);
 assert.ok(result.available);
 assert.equal(result.events.length,0);
 assert.equal(result.locations[0].count,100);
 assert.match(result.issues[0].reason,/quantities differ/);
 const replaced=trace([...rows,witness("WIT-3",action,"accept",75,35)],50);
 assert.ok(replaced.available);
 assert.equal(replaced.events[0].pieces,75);
 assert.equal(replaced.events[0].minute,35);
});

test("another move cannot draw an already consumed amount from the first bay",()=>{
 const one=move("TR-1","LOT-A",65);
 const two=move("TR-2","LOT-A",65,27,"START","OTHER");
 const rows=[flowers("LOT-A"),one,witness("W-1",one,"release"),witness("W-2",one,"accept"),
  two,witness("W-3",two,"accept"),witness("W-4",two,"release")];
 const result=trace(rows,50);
 assert.ok(result.available);
 assert.deepEqual(result.events.map(row=>row.id),["TR-1"]);
 assert.ok(result.issues.some(row=>/insufficient/.test(row.reason)));
 assert.equal(result.locations.find(row=>row.bay==="START")?.count,35);
});

test("old samples do not certify material newly moved into the same station",()=>{
 const action=move("TR-1","LOT-A",60);
 const old=grade("G-1","LOT-A","CHILL",48,21);
 const rows=[flowers("LOT-A"),old,action,witness("W-1",action,"release"),witness("W-2",action,"accept"),
  grade("G-2","LOT-A","CHILL",30,35)];
 const before=reviewSampling(storage(rows),"LOT-A","CHILL",32,20);
 const after=reviewSampling(storage(rows),"LOT-A","CHILL",35,20);
 assert.equal(before.permitted,0);
 assert.equal(before.groups[0].recordedBeforeTransfer,true);
 assert.equal(before.groups[0].usedByPresentDecision,false);
 assert.equal(after.permitted,30);
 assert.equal(after.groups[0].recordedBeforeTransfer,false);
 assert.equal(after.groups[0].usedByPresentDecision,true);
 const drift=gradeDrift(storage(rows),"LOT-A","CHILL",32,35);
 assert.equal(drift.prior?.passed,0);
 assert.equal(drift.next?.passed,30);
});

test("independent sample conflicts do not appear as confirmed quantities",()=>{
 const first=grade("GRADE-A","LOT-A","START",50,22,"A","DRAW-1");
 const second=grade("GRADE-B","LOT-A","START",55,22,"B","DRAW-1");
 const result=trace([flowers("LOT-A"),first,second],40);
 assert.ok(result.available);
 assert.equal(result.availableStems,0);
 assert.match(result.issues[0].reason,/contradictory/);
 assert.equal(result.issues[0].origin.length,2);
 const panel=panelSpread(storage([flowers("LOT-A"),first,second]),"LOT-A",40,20);
 assert.equal(panel.reports[0].samples,1);
 assert.equal(panel.reports[0].repeated,1);
});

test("grades below auction class and expired evidence affect different stages",()=>{
 const inTime=trace([flowers("LOT-A"),grade("GRADE-A","LOT-A","START",100,25,"C")],39);
 const expired=trace([flowers("LOT-A"),grade("GRADE-A","LOT-A","START",100,25)],91);
 assert.ok(inTime.available && expired.available);
 assert.equal(inTime.availableStems,0);
 assert.match(inTime.issues[0].reason,/below auction/);
 assert.equal(expired.availableStems,0);
 assert.equal(expired.locations[0].actual,"A");
 assert.equal(expired.events.length,0);
});

test("room inventory and freshness listing derive quantities from verified independent reports",()=>{
 const source=storage([...moved(),flowers("LOT-B",40),grade("GRADE-Q","LOT-B","START",40)]);
 const report=inventory(source,43,20);
 assert.equal(report.qualified,110);
 assert.equal(report.inspected,2);
 assert.equal(report.zones[0].bay,"CHILL");
 assert.equal(report.zones[0].held,30);
 const planned=auctionReadiness(source,"ROSE",43,95,10);
 assert.deepEqual(planned.ready.map(row=>row.id),["LOT-A","LOT-B"]);
 assert.equal(planned.held.length,0);
});

test("independent source removal changes both current bay and eligibility without altering history",()=>{
 const rows=moved();
 const left=crate("STATIC",rows.slice(0,4));
 const right=crate("LATE",rows.slice(4));
 const secured=study([left,right]);
 const loss=lostCabinet(secured,"LATE",40);
 assert.ok(loss.matched);
 assert.ok(loss.changes.some(row=>row.lot==="LOT-A" && JSON.stringify(row.remaining)!==JSON.stringify(row.was)));
 assert.equal(lostCabinet(secured,"NONE",40).matched,false);
 const readBefore=history(secured,"LOT-A",24,43,30);
 assert.ok(readBefore.events.some(row=>row.stems===100));
 assert.ok(readBefore.events.some(row=>row.stems===70));
 const movements=movementClaims(secured,"LOT-A",26,40);
 assert.ok(movements.known);
 assert.deepEqual(movements.stations.map(row=>row.balance),[60,-60]);
});

test("booking respects actual station and avoids reserving the same lot twice",()=>{
 const ready=storage(moved());
 const first={station:"START",species:"ROSE",minimum:25,maximum:35,slot:41,cutoff:50};
 const second={...first,minimum:10,slot:42};
 const plan=bookingPlan(ready,[second,first],40,200);
 assert.equal(plan.allocated,35);
 assert.equal(plan.visits[0].request.slot,41);
 assert.equal(plan.pending[0].available,5);
 const checked=checkAppointments(ready,plan,42,20_000);
 assert.equal(checked.kept,35);
 assert.equal(checked.pending.length,0);
 const insufficient=checkAppointments(ready,plan,42,1);
 assert.equal(insufficient.kept,0);
 assert.ok(insufficient.pending.every(row=>/allowance/.test(row.reason)));
});

test("only currently valid grades support an independently replayable checkout",async()=>{
 const source=crate("SOURCE",moved());
 const ready=study([source]);
 const evidence=memoryReader([source]);
 const inventoryConfirm=inventory(ready,40,40);
 const confirmed=new Custody(ready,40).trace("LOT-A");
 assert.ok(confirmed.available);
 assert.equal(confirmed.availableStems,inventoryConfirm.qualified);
 const bytes=await evidence(confirmed.origin[0]);
 assert.ok(bytes && bytes.length>50 && bytes.length<5000);
});

test("late complete dual signatures become visible at the later witness minute",()=>{
 const booked=move("TR-1","LOT-A",35,26);
 const rows=[flowers("LOT-A"),grade("START-G","LOT-A","START",100,22),booked,
  witness("WIT-LOW",booked,"release",35,31),witness("WIT-HI",booked,"accept",35,33),
  grade("DONE","LOT-A","CHILL",35,34)];
 const day=storage(rows);
 const waiting=new Custody(day,32).trace("LOT-A");
 const signed=new Custody(day,33).trace("LOT-A");
 const assessed=new Custody(day,34).trace("LOT-A");
 assert.ok(waiting.available && signed.available && assessed.available);
 assert.equal(waiting.events.length,0);
 assert.equal(waiting.locations[0].count,100);
 assert.equal(signed.events[0].minute,33);
 assert.equal(signed.locations[0].bay,"CHILL");
 assert.equal(signed.locations[0].count,35);
 assert.equal(signed.locations[0].passed,0);
 assert.equal(assessed.locations[0].passed,35);
 const lotHistory=history(day,"LOT-A",30,36,20);
 assert.deepEqual(lotHistory.events.map(row=>row.from),[30,33,34]);
 assert.equal(lotHistory.events[2].stems,35);
});
