import {makeContainer} from "../src/pack/directory.js";
import type {Class,Grade,Lot,Move,Witness} from "../src/coldroom/documents.js";

export function flowers(id:string,quantity=100,initialBay="START"):Lot {
 return {kind:"lot",id,species:"ROSE",quantity,initialBay,auctionClass:"B",arrival:10,latest:90};
}
export function grade(id:string,lot:string,bay:string,quantified:number,at=22,actual:Class="A",sample=id):Grade {
 return {kind:"grade",id,lot,sample,assessor:"ASSESSOR",bay,actual,quantified,at};
}
export function move(id:string,lot:string,pieces:number,at=26,origin="START",recipient="CHILL"):Move{
 return {kind:"move",id,lot,origin,recipient,at,pieces};
}
export function witness(id:string,movement:Move,side:Witness["side"],accepted=movement.pieces,at=movement.at+2):Witness{
 return {kind:"witness",id,lot:movement.lot,move:movement.id,bay:side==="accept"?movement.recipient:movement.origin,side,accepted,at};
}
export function crate(catalog:string,records:unknown[],compressed=true){
 return {catalog,bytes:makeContainer(records.map((value,index)=>({
  id:"BOX-"+String(index+1),material:Buffer.from(JSON.stringify(value)),compressed,
 })))};
}
export function moved(){
 const set=move("TR-1","LOT-A",60);
 return [flowers("LOT-A"),grade("GRADE-A","LOT-A","START",100),set,
  witness("WIT-1",set,"release"),witness("WIT-2",set,"accept"),
  grade("GRADE-B","LOT-A","CHILL",30,31),grade("GRADE-C","LOT-A","START",40,31)];
}
