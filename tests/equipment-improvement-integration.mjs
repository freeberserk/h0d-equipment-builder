import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
const code=readFileSync(new URL("../scripts/h0d-equipment-builder.js",import.meta.url),"utf8").replace(/^import[^\n]*\n/gm,"");
const ns="h0d-equipment-builder";
const defs=[
 {key:"w",kind:"weapon",name:"W",templateKey:"item-arme",props:{H0D_Arme_Categorie:"melee",H0D_Arme_Degats:"1d4",H0D_Arme_Type_Degats:"Contondant",H0D_Arme_Portee:0,H0D_Arme_Mains:1,H0D_Arme_Encombrement:1,H0D_Arme_Critique_Seuil:20,H0D_Arme_Critique_Multiplicateur:2,H0D_Arme_Active:true}},
 {key:"a",kind:"armor",name:"A",templateKey:"item-armure",props:{H0D_Armure_Type:"armure",H0D_Armure_Zone:"corps",H0D_Armure_Bonus_Defense:2,H0D_Armure_Encombrement:1,H0D_Armure_Active:true}}
];
const templates=new Map(defs.map(d=>[d.templateKey,{id:d.templateKey,system:{props:{},templateSystemUniqueVersion:42}}]));
for(const key of ["item-objet","item-ressource"])templates.set(key,{id:key,system:{props:{},templateSystemUniqueVersion:42}});
const tm={getTemplate:k=>templates.get(k),planEquipmentImprovementDefaults:(t,p)=>({applicable:true,additions:Object.hasOwn(p,"slot")?{}:{slot:false,value:"0"}})};
let id=0,fail=false,drop=false,reverse=true;
const world=[],actorItems=[],folders=[];
function make(data,list){
 const d=structuredClone(data);d.id="i"+(++id);d.uuid="Item."+d.id;
 d.getFlag=(s,k)=>d.flags[s]?.[k];d.toObject=()=>({system:structuredClone(d.system)});
 d.update=async changes=>{
  if(fail&&changes.system)throw Error("update failure");
  for(const [path,value] of Object.entries(changes)){
   let parent=d;const keys=path.split("."),last=keys.pop();
   for(const k of keys)parent=parent[k]??={};
   parent[last]=structuredClone(value);
  }
  if(drop&&changes["system.props"])delete d.system.props.slot;
 };
 list.push(d);return d;
}
const actor={documentName:"Actor",createEmbeddedDocuments:async(_t,p)=>p.map(x=>make(x,actorItems)),deleteEmbeddedDocuments:async(_t,ids)=>{for(let i=actorItems.length-1;i>=0;i--)if(ids.includes(actorItems[i].id))actorItems.splice(i,1);}};
const cat={getStatus:()=>({ready:true}),getDefinition:k=>structuredClone(defs.find(d=>d.key===k)),getStockEligibleDefinitions:()=>structuredClone(defs)};
const ctx={actor,game:{user:{isGM:true},items:world,folders,modules:new Map([["h0d-template-manager",{active:true,api:tm}],["h0d-catalogue",{active:true,api:cat}]])},Hooks:{once:()=>{}},console,foundry:{utils:{deepClone:structuredClone,mergeObject:(a,b)=>({...a,...b}),randomID:()=>"stock"+(++id),escapeHTML:String}},Folder:{create:async x=>{const f={...x,id:"f"+(++id)};folders.push(f);return f;}},Item:{implementation:{createDocuments:async payload=>{const docs=payload.map(x=>make(x,world));return reverse?docs.reverse():docs;}}},ChatMessage:{create:async()=>{}}};
vm.createContext(ctx);vm.runInContext(code,ctx);const run=x=>vm.runInContext(x,ctx);
const provider=tm.planEquipmentImprovementDefaults;delete tm.planEquipmentImprovementDefaults;
assert.equal(run('checkActorDelivery("w").ok'),false);
await assert.rejects(run('buildReferenceItem("w")'),/Template Manager compatible/);
await assert.rejects(run('buildStock({origin:"*",count:2})'),/Template Manager compatible/);
assert.equal(world.length,0);assert.equal(folders.length,0);
tm.planEquipmentImprovementDefaults=provider;
const w=await run('buildReferenceItem("w",{mode:"skip"})');assert.equal(w.system.props.slot,false);
w.system.props.slot=true;const snapshot=JSON.stringify(w.system);
assert.equal((await run('buildReferenceItem("w",{mode:"skip"})')).id,w.id);
for(const mode of ["update","replace"])await assert.rejects(run('buildReferenceItem("w",{mode:"'+mode+'"})'),/H0D P0/);
assert.equal(JSON.stringify(w.system),snapshot);
const stock=await run('buildStock({origin:"*",count:4,label:"test"})');
assert.equal(stock.items.length,4);
for(const i of stock.items){const def=defs.find(d=>d.key===i.getFlag(ns,"catalogKey"));assert.equal(i.name,def.name);assert.equal(i.system.props.slot,false);for(const [k,v] of Object.entries(def.props))assert.equal(i.system.props[k],v);}
const one=stock.items[0];const plan={def:defs.find(d=>d.key===one.getFlag(ns,"catalogKey"))};
assert.throws(()=>run('matchStockItems([], [{}], "bad")'),/partiellement/);
const report=await run('buildValidationCatalog()');assert.equal(report.created,2);
const again=await run('buildValidationCatalog()');assert.equal(again.created,0);assert.equal(again.skipped,2);
const delivered=await run('createActorItems("a",actor,{units:2})');
assert.equal(delivered.length,2);assert.ok(delivered.every(i=>i.system.props.slot===false&&i.system.props.H0D_Armure_Active===false));
const original=actorItems.length;fail=true;await assert.rejects(run('createActorItems("w",actor)'),/update failure/);fail=false;
drop=true;await assert.rejects(run('createActorItems("w",actor)'),/non conforme/);drop=false;
assert.equal(actorItems.length,original);
assert.equal(defs[0].props.slot,undefined);assert.equal(templates.get("item-arme").system.props.slot,undefined);
// Resource regression: real template identity, declared default, no catalogue mutation.
const resource={key:"r",kind:"resource",name:"R",templateKey:"item-ressource",props:{
  H0D_Ressource_Type:"Composant",H0D_Ressource_Qualite:"Standard",
  H0D_Ressource_Quantite:"1",H0D_Ressource_Charge_Unitaire:"0",H0D_Ressource_Valeur_Unitaire:"1"
}};
defs.push(resource);
const rt=templates.get("item-ressource");
rt.id="H0DResTpl0000001";
rt.system.body={contents:[{key:"H0D_Stockage",type:"select",defaultValue:"PJ",options:[{key:"PJ"},{key:"Monture"}]}]};
const field=rt.system.body.contents[0];
assert.equal(run('checkActorDelivery("r").ok'),true);
const r=await run('buildReferenceItem("r",{mode:"skip"})');
assert.equal(r.system.props.H0D_Stockage,"PJ");
const [pile]=await run('createActorItems("r",actor,{units:5})');
assert.equal(pile.system.props.H0D_Stockage,"PJ");
assert.equal(pile.system.props.H0D_Ressource_Quantite,"5");
assert.equal(resource.props.H0D_Stockage,undefined);
assert.equal(rt.system.props.H0D_Stockage,undefined);
resource.props.H0D_Stockage="Monture";
assert.equal(run('prepareDefinition(getDefinition("r")).props.H0D_Stockage'),"Monture");
const [mounted]=await run('createActorItems("r",actor,{units:2})');
assert.equal(mounted.system.props.H0D_Stockage,"PJ","delivery targets the buyer's inventory");
resource.props.H0D_Stockage="invalid";
assert.equal(run('checkActorDelivery("r").ok'),false);
delete resource.props.H0D_Stockage;
field.defaultValue="invalid";
const beforeInvalid=actorItems.length;
assert.equal(run('checkActorDelivery("r").ok'),false);
await assert.rejects(run('createActorItems("r",actor)'),/stockage du template Ressource/);
assert.equal(actorItems.length,beforeInvalid);
field.defaultValue="PJ";
const rs=await run('buildStock({origin:"*",kind:"resource",count:2,label:"resources"})');
assert.equal(rs.items.length,2);
assert.ok(rs.items.every(x=>x.system.props.H0D_Stockage==="PJ"));
console.log("OK — equipment preparation, protected existing references, stock identity, delivery, rollback and resource storage.");
