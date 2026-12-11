import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
const code=readFileSync(new URL("../scripts/h0d-equipment-builder.js",import.meta.url),"utf8").replace(/^import[^\n]*\n/gm,"");
const base={key:"fleches-renforcees",name:"Flèches renforcées",kind:"object",templateKey:"item-objet",
  props:{H0D_Objet_Type:"Munition",H0D_Objet_Quantite:"10",H0D_Objet_Charge_Unitaire:"0",H0D_Objet_Actif:true,H0D_Stockage:"Coffre",H0D_Objet_Munition_Bonus_Attaque:"1"},
  catalogue:{pret_pour_builder:true}};
let def=structuredClone(base), next=0, fail=false, tamper=false, mutatePayload=false;
const existing={id:"old",name:"Objet personnalisé",system:{props:{H0D_Objet_Quantite:"3"}}};
const actor={documentName:"Actor",items:[existing],
  async createEmbeddedDocuments(type,sources){
    assert.equal(type,"Item");const item=structuredClone(sources[0]);item.id="new"+(++next);
    item.getFlag=(ns,k)=>item.flags[ns][k];
    item.update=async changes=>{
      if(fail&&changes.system)throw Error("CSB failed");
      for(const [path,value] of Object.entries(changes)){
        let parent=item;const keys=path.split("."),last=keys.pop();
        for(const k of keys)parent=parent[k]??={};
        parent[last]=structuredClone(value);
      }
      if(tamper&&Object.hasOwn(changes,"system.props.H0D_Objet_Quantite"))item.system.props.H0D_Objet_Munition_Bonus_Attaque="9";
      // Foundry may append _id or expand dotted keys during update.
      if(mutatePayload&&Object.hasOwn(changes,"system.props.H0D_Objet_Quantite")){
        for(const key of Object.keys(changes))delete changes[key];
        changes._id=item.id;
        changes.system={props:{H0D_Objet_Quantite:item.system.props.H0D_Objet_Quantite}};
      }
    };
    actor.items.push(item);return [item];
  },
  async deleteEmbeddedDocuments(type,ids){assert.equal(type,"Item");this.items=this.items.filter(x=>!ids.includes(x.id));}
};
const template={id:"H0DObjTpl0000001",system:{templateSystemUniqueVersion:42,uniqueId:"old",props:{H0D_Objet_Type:"",H0D_Objet_Quantite:"1",H0D_Objet_Charge_Unitaire:"0"}}};
const ctx={actor,game:{user:{isGM:true},modules:new Map([
  ["h0d-catalogue",{active:true,api:{getStatus:()=>({ready:true}),getDefinition:k=>k===def?.key?structuredClone(def):null}}],
  ["h0d-template-manager",{active:true,api:{getTemplate:k=>k===def?.templateKey?template:null}}]
])},Hooks:{once:()=>{}},console,foundry:{utils:{deepClone:structuredClone,randomID:()=>"id"+next,
  mergeObject:(a,b)=>({...a,...b})}}};
vm.createContext(ctx);vm.runInContext(code,ctx);
const run=x=>vm.runInContext(x,ctx);
assert.equal(run('checkActorDelivery("fleches-renforcees").ok'),true);
const [item]=await run('createActorItems("fleches-renforcees",actor,{units:5})');
assert.equal(item.name,base.name);
assert.equal(item.system.template,template.id);
assert.equal(item.system.props.H0D_Objet_Quantite,"5");
assert.equal(item.system.props.H0D_Objet_Munition_Bonus_Attaque,"1");
assert.equal(item.system.props.H0D_Stockage,"PJ");
assert.equal(item.system.props.H0D_Objet_Actif,false);
assert.equal(item.getFlag("h0d-equipment-builder","catalogKey"),base.key);
assert.equal(existing.system.props.H0D_Objet_Quantite,"3");
assert.equal(template.system.props.H0D_Objet_Quantite,"1");
mutatePayload=true;
const [second]=await run('createActorItems("fleches-renforcees",actor,{units:5})');
mutatePayload=false;
assert.notEqual(item.id,second.id);
assert.equal(second.system.props.H0D_Objet_Quantite,"5");
assert.equal(second.system.props.H0D_Objet_Munition_Bonus_Attaque,"1");
assert.ok(!Object.hasOwn(second.system.props,""));
assert.equal(item.system.props.H0D_Objet_Quantite,"5");
let count=actor.items.length;
for(const meta of [{pret_pour_builder:false},{mj_seul:true},{non_marchand:true},{statut:"validee_mj_generation_manuelle"},{parametres_encore_provisoires:["charge"]}]){
  def={...structuredClone(base),catalogue:meta};
  assert.equal(run('checkActorDelivery("fleches-renforcees").ok'),false);
  await assert.rejects(run('createActorItems("fleches-renforcees",actor)'),/non livrable/);
}
def=structuredClone(base);delete def.props.H0D_Objet_Charge_Unitaire;
assert.equal(run('checkActorDelivery("fleches-renforcees").ok'),false);
await assert.rejects(run('createActorItems("fleches-renforcees",actor)'),/Charge_Unitaire/);
def=structuredClone(base);def.catalogue={visible_au_stock_standard:false};
assert.equal(run('checkActorDelivery("fleches-renforcees").ok'),true,"An explicit special offer is not an automatic stock draw");
await assert.rejects(run('createActorItems("missing",actor)'),/absente/);
fail=true;await assert.rejects(run('createActorItems("fleches-renforcees",actor)'),/CSB failed/);fail=false;
tamper=true;mutatePayload=true;
await assert.rejects(run('createActorItems("fleches-renforcees",actor)'),/non conformes après création : "H0D_Objet_Munition_Bonus_Attaque"/);
tamper=false;mutatePayload=false;
assert.equal(actor.items.length,count);
ctx.game.user.isGM=false;await assert.rejects(run('createActorItems("fleches-renforcees",actor)'),/réservée au MJ/);
assert.equal(actor.items.length,count);
console.log("OK : création directe, unités, provenance, contrôles et compensation sans prototype.");
