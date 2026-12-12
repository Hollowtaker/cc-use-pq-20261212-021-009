import {code,size} from "./limits.js";
import {originKey,stableOrigins,type Origin,type Warehouse} from "./warehouse.js";
import {Custody} from "../coldroom/custody.js";

type History={catalog:string;boxes:number;issues:number;ready:number;bytes:number;suspects:Origin[]};
export function statusReport(snapshot:Warehouse,cutoff:number,detail:number){
 size(detail,1,350,"maximum catalog detail count");
 const ledger=new Custody(snapshot,cutoff);
 const byCatalog=new Map<string,History>();
 for(const row of snapshot.catalogs) {
  byCatalog.set(row.name,{catalog:row.name,boxes:row.boxes,issues:0,ready:0,bytes:row.size,suspects:[]});
 }
 for(const record of snapshot.exceptions){
  const state=byCatalog.get(record.catalog)??{catalog:record.catalog,boxes:0,issues:0,ready:0,bytes:0,suspects:[]};
  state.issues++;
  byCatalog.set(record.catalog,state);
 }
 const unassigned=[];
 const noted=new Set<string>();
 for(const lot of ledger.lots()){
  const judged=ledger.trace(lot);
  if(!judged.available) unassigned.push({lot,cause:judged.cause});
  if(judged.available && judged.availableStems>0){
   for(const catalog of new Set(judged.origin.map(row=>row.catalog))){
    const state=byCatalog.get(catalog);
    if(state) state.ready++;
   }
  }
  for(const issue of judged.issues){
   for(const source of issue.origin){
    const state=byCatalog.get(source.catalog);
    const key=originKey(source);
    if(state && !noted.has(key)){
     noted.add(key);
     state.suspects.push(source);
    }
   }
  }
 }
 const listing=[...byCatalog].sort(([a],[b])=>a.localeCompare(b,"en")).map(([,row])=>{
  const suspect=stableOrigins(row.suspects);
  return {...row,suspects:suspect.slice(0,detail),suspectBytes:suspect.reduce((n,item)=>n+item.length,0),
   remainingSuspects:Math.max(0,suspect.length-detail)};
 });
 return {through:cutoff,listing,unassigned:unassigned.slice(0,detail),unassignedCount:unassigned.length};
}

export function inspectClaim(snapshot:Warehouse,catalog:string,box:string,maximum:number){
 code(catalog);
 code(box);
 size(maximum,1,150,"maximum lookup result count");
 const material=snapshot.documents.filter(row=>row.where.catalog===catalog && row.where.box===box);
 const issues=snapshot.exceptions.filter(row=>row.catalog===catalog && (row.box===box || row.box===null));
 const details=material.slice(0,maximum).map(row=>({record:row.document,bytes:row.where.length,exact:row.where}));
 const otherwise=[];
 for(const row of material){
  const document=row.document;
  const related=document.kind==="lot"?document.id:document.lot;
  for(const item of snapshot.documents){
   if(item.where.catalog===catalog) continue;
   const d=item.document;
   if((d.kind==="lot"?d.id:d.lot)!==related) continue;
   if(d.kind===document.kind && d.id===document.id) otherwise.push(item.where);
  }
 }
 const options=stableOrigins(otherwise);
 return {catalog,box,details,issues,otherCatalogs:options.slice(0,maximum),count:options.length};
}
