import {code,properties,size} from "../pack/limits.js";
export const classes=["A","B","C"] as const;
export type Class=typeof classes[number];
export type Lot={kind:"lot";id:string;species:string;quantity:number;initialBay:string;auctionClass:Class;arrival:number;latest:number};
export type Grade={kind:"grade";id:string;lot:string;sample:string;assessor:string;bay:string;actual:Class;quantified:number;at:number};
export type Move={kind:"move";id:string;lot:string;origin:string;recipient:string;at:number;pieces:number};
export type Witness={kind:"witness";id:string;lot:string;move:string;bay:string;accepted:number;at:number;side:"release"|"accept"};
export type Document=Lot|Grade|Move|Witness;

function score(value:unknown) {
 if (typeof value!=="string" || !classes.includes(value as Class)) throw new TypeError("unknown quality class");
 return value as Class;
}
function amount(value:unknown,minimum=0) { return size(value,minimum,100000,"flower stem amount is invalid"); }
function instant(value:unknown) { return size(value,0,4_000_000_000,"inventory time is invalid"); }

function lot(raw:unknown):Lot {
 const d=properties(raw,["kind","id","species","quantity","initialBay","auctionClass","arrival","latest"]);
 const arrival=instant(d.arrival);
 const latest=instant(d.latest);
 if (arrival>latest) throw new RangeError("lot expiration predates entry");
 return {kind:"lot",id:code(d.id),species:code(d.species),quantity:amount(d.quantity,1),
   initialBay:code(d.initialBay),auctionClass:score(d.auctionClass),arrival,latest};
}

function grade(raw:unknown):Grade {
 const d=properties(raw,["kind","id","lot","sample","assessor","bay","actual","quantified","at"]);
 return {kind:"grade",id:code(d.id),lot:code(d.lot),sample:code(d.sample),assessor:code(d.assessor),
   bay:code(d.bay),actual:score(d.actual),quantified:amount(d.quantified),at:instant(d.at)};
}

function move(raw:unknown):Move {
 const d=properties(raw,["kind","id","lot","origin","recipient","at","pieces"]);
 const origin=code(d.origin),recipient=code(d.recipient);
 if (origin===recipient) throw new TypeError("both sides of a move are the same");
 return {kind:"move",id:code(d.id),lot:code(d.lot),origin,recipient,at:instant(d.at),pieces:amount(d.pieces,1)};
}

function witness(raw:unknown):Witness {
 const d=properties(raw,["kind","id","lot","move","bay","accepted","at","side"]);
 if (d.side!=="release" && d.side!=="accept") throw new TypeError("unknown side of crate handoff");
 return {kind:"witness",id:code(d.id),lot:code(d.lot),move:code(d.move),bay:code(d.bay),
   accepted:amount(d.accepted),at:instant(d.at),side:d.side};
}

export function decodeDocument(material:Buffer):Document {
 const value:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(material));
 switch ((value as {kind?:unknown}|null)?.kind) {
  case "lot":return lot(value);
  case "grade":return grade(value);
  case "move":return move(value);
  case "witness":return witness(value);
  default:throw new TypeError("invalid packed flower box document");
 }
}
