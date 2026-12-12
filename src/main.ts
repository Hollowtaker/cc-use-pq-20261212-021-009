import {readBoxes} from "./pack/directory.js";
import {intake,readList,readLocal,localReader} from "./pack/warehouse.js";
import {packedLimit,size} from "./pack/limits.js";
import {statusReport,inspectClaim} from "./pack/exceptions.js";
import {repackVerified} from "./pack/recovery.js";
import {Custody} from "./coldroom/custody.js";
import {auctionReadiness,inventory,lostCabinet} from "./coldroom/board.js";
import {reviewSampling,panelSpread} from "./coldroom/review-grade.js";
import {history,gradeDrift,movementClaims} from "./coldroom/inspection.js";
import {bookingPlan} from "./coldroom/schedule.js";
import {checkAppointments} from "./coldroom/settle-books.js";
import {receiptIndex,reconsiderHandoff} from "./exchange/consolidate.js";
import {auditProof,issueHandoff,maxMaterial} from "./exchange/proof.js";
import {compareCabinet,getHandoff,putHandoff} from "./exchange/cabinet.js";
import {inspectConsignment,packConsignment} from "./exchange/consignment.js";

function integer(raw:string,max:number,subject:string){
 return size(/^\d+$/.test(raw)?Number(raw):null,0,max,subject);
}
function minute(raw:string){return integer(raw,4_000_000_000,"minute outside range");}
async function json(path:string,limit=192*1024){
 const raw=await readLocal(path,limit);
 return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)) as unknown;
}
async function run([command,path,...args]:string[]){
 if(!command || !path) throw new TypeError("expected command and local input path");
 const [a,b,c,d,e]=args;
 if(command==="receipt" && !args.length) return (await getHandoff(path)).decision;
 if(command==="cabinet-history" && args.length===2){
  const value=await json(path);
  if(!Array.isArray(value)) throw new TypeError("cabinet history input must be a list of paths");
  const paths=value.map(item=>{
   if(typeof item!=="string" || !item || item.includes("\0")) throw new TypeError("cabinet history path is invalid");
   return item;
  });
  return compareCabinet(paths,a,minute(b));
 }
 if(command==="pickup" && args.length===1) return inspectConsignment(await json(path,10*1024*1024),a);
 if(command==="decode" && !args.length){
  const box=readBoxes(await readLocal(path,packedLimit));
  return {...box,records:box.records.map(entry=>entry.state==="decoded"
   ? {id:entry.id,path:entry.path,geometry:entry.descriptor,size:entry.material.length}
   : entry)};
 }
 if(command==="repack" && args.length===2 && (a==="plain" || a==="deflate")){
  const result=repackVerified(await readLocal(path,packedLimit),integer(b,packedLimit,"output capacity"),a);
  return result.written?{...result,bytes:result.bytes.toString("base64")}:result;
 }
 const links=await readList(path);
 const warehouse=await intake(links);
 switch(command){
  case "summary":
   if(args.length===2) return inventory(warehouse,minute(a),integer(b,200,"room count"));
   break;
  case "lot":
   if(args.length===2) return new Custody(warehouse,minute(b)).trace(a);
   break;
  case "window":
   if(args.length===4) return auctionReadiness(warehouse,a,minute(b),minute(c),integer(d,200,"lot count"));
   break;
  case "source-loss":
   if(args.length===2) return lostCabinet(warehouse,a,minute(b));
   break;
  case "catalog":
   if(args.length===2) return statusReport(warehouse,minute(a),integer(b,350,"catalog count"));
   break;
  case "claim":
   if(args.length===2) return inspectClaim(warehouse,a,b,40);
   break;
  case "samples":
   if(args.length===3) return reviewSampling(warehouse,a,b,minute(c),160);
   break;
  case "panel":
   if(args.length===2) return panelSpread(warehouse,a,minute(b),200);
   break;
  case "history":
   if(args.length===4) return history(warehouse,a,minute(b),minute(c),integer(d,200,"history rows"));
   break;
  case "movement":
   if(args.length===3) return movementClaims(warehouse,a,minute(b),minute(c));
   break;
  case "grade":
   if(args.length===4) return gradeDrift(warehouse,a,b,minute(c),minute(d));
   break;
  case "book":
   if(args.length===3) return bookingPlan(warehouse,await json(a),minute(b),integer(c,300000,"booked amount"));
   break;
  case "check-bookings":
   if(args.length===3) return checkAppointments(warehouse,await json(a,5*1024*1024),minute(b),integer(c,maxMaterial,"recheck limit"));
   break;
  case "receipt-index":
   if(args.length===2){
    const file=await json(a);
    if(!Array.isArray(file) || file.some(item=>typeof item!=="string")) throw new TypeError("expected a list of local receipt paths");
    const contents=[];
    for(const path of file) contents.push(await json(path,5*1024*1024));
    return receiptIndex(contents,minute(b),120);
   }
   break;
  case "reconsider":
   if(args.length===4) return reconsiderHandoff(warehouse,(await getHandoff(a)).complete,
    {bay:b,at:minute(c),minimum:1,budget:integer(d,maxMaterial,"reissue budget")},await localReader(links));
   break;
  case "consign":
   if(args.length===3) return packConsignment(warehouse,await json(a),minute(b),
    integer(c,6*1024*1024,"consignment capacity"),await localReader(links));
   break;
  case "audit":
   if(args.length===1) return auditProof((await getHandoff(a)).complete,await localReader(links));
   break;
  case "issue":
   if(args.length===4 || args.length===5){
    const result=await issueHandoff(warehouse,{lot:a,bay:b,at:minute(c),minimum:1,budget:integer(d,maxMaterial,"proof allowance")},await localReader(links));
    return result.released && e?putHandoff(e,result.proof):result;
   }
 }
 throw new TypeError("incorrect command and argument combination");
}
try{process.stdout.write(JSON.stringify(await run(process.argv.slice(2)))+"\n");}
catch(error){
 process.stderr.write((error instanceof Error?error.message:"could not check the cold room material")+"\n");
 process.exitCode=1;
}
