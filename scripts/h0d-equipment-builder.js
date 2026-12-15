import {ensureManagedLauncherMacro} from "./h0d-launcher-macro.js";
const MODULE_ID = "h0d-equipment-builder";
const MODULE_VERSION = "0.2.9";
const ROOT_FOLDER = "H0D — Équipement généré";
const STOCK_ROOT_FOLDER = "H0D — Stocks générés";
const REFERENCE_FOLDER = "H0D — Catalogue de validation";

const TEMPLATE_KEYS = {
  weapon: "item-arme",
  armor: "item-armure",
  object: "item-objet",
  resource: "item-ressource"
};

const KIND_LABELS = {
  weapon: "Armes",
  armor: "Armures & protections",
  object: "Objets",
  resource: "Ressources"
};

// Références historiques uniquement dans l'historique Git ; aucun stockage local.
const CATALOG = new Map(); // API de compatibilité vide, aucune référence parallèle.

function clone(v) { return foundry.utils.deepClone(v); }
function esc(v) { return foundry.utils.escapeHTML(String(v ?? "")); }
function notify(type, msg) { ui.notifications?.[type]?.(msg); }

function tmApi() {
  const mod = game.modules?.get("h0d-template-manager");
  return mod?.active && mod.api ? mod.api : null;
}

function template(key) {
  try { return tmApi()?.getTemplate?.(key) ?? null; }
  catch (err) {
    console.warn(`${MODULE_ID} | template ${key}`, err);
    return null;
  }
}

function templateVersion(t) {
  return Number(t?.system?.templateSystemUniqueVersion ?? 0);
}

function templateState() {
  if (!tmApi()) return {ok:false, message:"H0D Template Manager v0.3.0+ est requis."};
  const missing = Object.values(TEMPLATE_KEYS).filter(key => !template(key));
  if (missing.length) return {ok:false, message:`Templates manquants : ${missing.join(", ")}`};
  return {ok:true, message:"Arme · Armure · Objet · Ressource disponibles"};
}

function systemFromTemplate(t) {
  const s = clone(t.system ?? {});
  s.template = t.id;
  s.templateSystemUniqueVersion = templateVersion(t);
  if (Object.prototype.hasOwnProperty.call(s, "uniqueId")) s.uniqueId = foundry.utils.randomID();
  return s;
}

// The resource container filters on this select. Read the actual template
// default, not an inferred mechanical value, and preserve explicit storage.
function prepareResourceStorage(t,props) {
  const key="H0D_Stockage";
  const data=typeof t.toObject==="function"?t.toObject():t;
  if(t.id!=="H0DResTpl0000001")
    throw new Error("H0D : identité du template Ressource incohérente.");
  const fields=[];
  function walk(node){
    if(!node || typeof node!=="object")return;
    if(node.key===key)fields.push(node);
    for(const child of Object.values(node))walk(child);
  }
  walk(data.system?.body);
  const field=fields[0];
  const options=field?.options;
  if(fields.length!==1 || field.type!=="select" ||
      !Array.isArray(options) ||
      field.defaultValue!=="PJ" || !options.some(o=>o.key==="PJ"))
    throw new Error("H0D : stockage du template Ressource absent ou incompatible.");
  if(!Object.hasOwn(props,key))props[key]=field.defaultValue;
  else if(!options.some(o=>o.key===props[key]))
    throw new Error("H0D : stockage Ressource explicite invalide ; arbitrage MJ requis.");
}

// Structural defaults only: Template Manager owns the empty slot semantics.
function prepareDefinition(def) {
  if (!Object.hasOwn(TEMPLATE_KEYS,def.kind) || TEMPLATE_KEYS[def.kind]!==def.templateKey ||
      !def.props || typeof def.props!=="object" || Array.isArray(def.props))
    throw new Error("Définition ou type de template incohérent : "+def.key);
  const t=template(def.templateKey);
  if (!t) throw new Error("Template canonique introuvable : "+def.templateKey);
  const props=clone(def.props);
  if (["weapon","armor"].includes(def.kind)) {
    const api=tmApi();
    if(typeof api?.planEquipmentImprovementDefaults!=="function")
      throw new Error("H0D : Template Manager compatible avec l'initialisation des améliorations requis.");
    const plan=api.planEquipmentImprovementDefaults(t,props);
    if(plan?.applicable!==true || !plan.additions || typeof plan.additions!=="object")
      throw new Error("H0D : template d'équipement non reconnu pour les améliorations.");
    for(const [key,value] of Object.entries(plan.additions)){
      if(Object.hasOwn(props,key))throw new Error("H0D : initialisation non additive : "+key);
      props[key]=clone(value);
    }
  }
  if(def.kind==="resource")prepareResourceStorage(t,props);
  return {t,props};
}

function assertPreparedItem(doc,def,prepared) {
  const {t,props}=prepared;
  const raw=typeof doc.toObject==="function"?doc.toObject().system?.props:doc.system?.props;
  const bad=Object.keys(props).filter(k=>!Object.hasOwn(raw??{},k)||!deliveryValueMatches(raw[k],props[k]));
  if(bad.length || doc.system?.template!==t.id ||
      Number(doc.system?.templateSystemUniqueVersion)!==templateVersion(t) ||
      doc.getFlag(MODULE_ID,"catalogKey")!==def.key ||
      doc.getFlag(MODULE_ID,"kind")!==def.kind)
    throw new Error("Équipement non conforme après création : "+def.key+" ; "+bad.join(", "));
}

async function forceTemplateAndProps(doc, t, props) {
  const base = clone(t.system ?? {});
  base.template = t.id;
  base.templateSystemUniqueVersion = templateVersion(t);
  if (Object.prototype.hasOwnProperty.call(base, "uniqueId")) {
    base.uniqueId = doc.system?.uniqueId || foundry.utils.randomID();
  }

  // Include prepared inputs in both writes; CSB may reconstruct props.
  base.props=foundry.utils.mergeObject(clone(base.props??{}),clone(props??{}),
    {inplace:false,insertKeys:true,overwrite:true});
  await doc.update({system:base});

  // 2) Réinjecter les données après initialisation du template.
  const merged = foundry.utils.mergeObject(
    clone(doc.system?.props ?? {}),
    clone(props ?? {}),
    {inplace:false, insertKeys:true, overwrite:true}
  );

  await doc.update({
    "system.template": t.id,
    "system.templateSystemUniqueVersion": templateVersion(t),
    "system.props": merged
  });
}

async function ensureItemFolder(name, parent=null) {
  let folder = game.folders?.find(f =>
    f.type === "Item" &&
    f.name === name &&
    String(f.folder?.id ?? f.folder ?? "") === String(parent ?? "")
  );
  if (!folder) folder = await Folder.create({name, type:"Item", folder:parent});
  return folder;
}

/** H0D Catalogue est la seule source de référence exécutable. */
function h0dCatalogueApi(){
  const mod=game.modules?.get("h0d-catalogue");
  const api=mod?.active?(mod.api??game.h0dCatalogue):null;
  return api?.getStatus?.()?.ready?api:null;
}
function requireCatalogue(){
  const api=h0dCatalogueApi();
  if(!api)throw new Error("H0D Catalogue doit être installé, activé et prêt avant de générer un équipement.");
  return api;
}
function effectiveDefinitions({includeLegacy=false,includeRestricted=true}={}){
  return h0dCatalogueApi()?.getDefinitions({includeRestricted})??[];
}
function stockEligibleDefinitions(){return h0dCatalogueApi()?.getStockEligibleDefinitions?.()??[];}
function catalogueBridgeStatus(){
  const api=h0dCatalogueApi();
  return {ready:!!api,canonical:api?.getStatus?.().references??0,legacyUnmapped:[],
    stockEligible:stockEligibleDefinitions().length,source:api?"h0d-catalogue":"catalogue-absent"};
}
function getDefinition(key){return h0dCatalogueApi()?.getDefinition(key)??null;}
function getReferenceCatalog(){return effectiveDefinitions();}
function getValidationReferences() {
  return getReferenceCatalog().map(d => ({
    key:d.key,
    name:d.name,
    kind:d.kind,
    templateKey:d.templateKey,
    origin:d.origin,
    expectedProps:clone(d.props),
    legacyUnmapped:d.legacyUnmapped===true,
    legacyValidation:clone(d.legacyValidation??null),
    source:d.source,
    tier:d.tier
  }));
}

/** API historique conservée sans mémorisation de définitions concurrentes. */
function registerDefinition(def){
  if(!def?.key)throw new Error("Référence Catalogue requise.");
  const canonical=getDefinition(def.key);
  if(!canonical)throw new Error("Référence non présente dans H0D Catalogue : "+def.key);
  return canonical;
}
function registerDefinitions(defs=[]){return defs.map(registerDefinition);}
function itemCreateData(def, {folderId=null, img=null, stockId=null, copyIndex=null, prepared=null}={}) {
  const {t,props}=prepared??prepareDefinition(def);
  const system=systemFromTemplate(t);
  system.props=foundry.utils.mergeObject(clone(system.props??{}),clone(props),
    {inplace:false,insertKeys:true,overwrite:true});
  return {
    name:def.name,
    type:"equippableItem",
    img:img || def.img || t.img || "icons/svg/item-bag.svg",
    folder:folderId,
    system,
    flags:{
      [MODULE_ID]:{
        generated:true,
        catalogKey:def.key,
        kind:def.kind,
        origin:def.origin,
        tier:def.tier ?? 1,
        source:def.source,
        sourceTemplateId:t.id,
        stockId,
        copyIndex
      }
    }
  };
}

async function applyDefinition(doc, def, prepared=prepareDefinition(def)) {
  const {t,props}=prepared;
  await forceTemplateAndProps(doc,t,props);
  await doc.update({
    name:def.name,
    [`flags.${MODULE_ID}.generated`]:true,
    [`flags.${MODULE_ID}.catalogKey`]:def.key,
    [`flags.${MODULE_ID}.kind`]:def.kind,
    [`flags.${MODULE_ID}.origin`]:def.origin,
    [`flags.${MODULE_ID}.tier`]:def.tier ?? 1,
    [`flags.${MODULE_ID}.source`]:def.source,
    [`flags.${MODULE_ID}.sourceTemplateId`]:t.id
  });
  assertPreparedItem(doc,def,prepared);
  return doc;
}

async function buildReferenceItem(key, {mode="update"}={}) {
  requireCatalogue();
  const state = templateState();
  if (!state.ok) throw new Error(state.message);

  const def = getDefinition(key);
  if (!def) throw new Error(`Référence absente de H0D Catalogue : ${key}`);
  if(def.legacyValidation?.blocked===true)throw new Error(`Équipement historique ${key} : ${def.legacyValidation.reason}`);
  if(def.catalogue?.pret_pour_builder===false)throw new Error(`Plan non finalisé dans H0D Catalogue : ${key}`);
  

  const matches=Array.from(game.items??[]).filter(i=>
    i.getFlag(MODULE_ID,"generated")===true &&
    i.getFlag(MODULE_ID,"catalogKey")===key &&
    !i.getFlag(MODULE_ID,"stockId") &&
    i.getFlag(MODULE_ID,"validationReference")!==true);
  if(matches.length>1)throw new Error("H0D P0 : plusieurs références existantes ; arbitrage MJ requis.");
  if(matches.length){
    if(mode==="skip")return matches[0];
    throw new Error("H0D P0 : reconstruction d'un Item existant suspendue ; utiliser Ignorer ou la maintenance ciblée.");
  }
  const prepared=prepareDefinition(def);
  const root = await ensureItemFolder(ROOT_FOLDER);
  const kindFolder = await ensureItemFolder(KIND_LABELS[def.kind] || "Autres", root.id);
  const originFolder = await ensureItemFolder(def.origin || "Sans origine", kindFolder.id);
  const [item]=await Item.implementation.createDocuments([
    itemCreateData(def,{folderId:originFolder.id,prepared})
  ]);
  if(!item)throw new Error("Création d'Item non confirmée : "+key);
  await applyDefinition(item,def,prepared);

  return item;
}


const DELIVERY_FIELDS = {
  weapon:{text:["H0D_Arme_Categorie","H0D_Arme_Degats","H0D_Arme_Type_Degats"],numeric:["H0D_Arme_Portee","H0D_Arme_Mains","H0D_Arme_Encombrement","H0D_Arme_Critique_Seuil","H0D_Arme_Critique_Multiplicateur"]},
  armor:{text:["H0D_Armure_Type","H0D_Armure_Zone"],numeric:["H0D_Armure_Bonus_Defense","H0D_Armure_Encombrement"]},
  object:{text:["H0D_Objet_Type"],numeric:["H0D_Objet_Quantite","H0D_Objet_Charge_Unitaire"]},
  resource:{text:["H0D_Ressource_Type","H0D_Ressource_Qualite"],numeric:["H0D_Ressource_Quantite","H0D_Ressource_Charge_Unitaire","H0D_Ressource_Valeur_Unitaire"]}
};
function requireActorDeliveryDefinition(key) {
  requireCatalogue();
  const def=getDefinition(key);
  if (!def || def.key !== key) throw new Error("Référence absente de H0D Catalogue : "+key);
  const meta=def.catalogue??{};
  if (def.legacyValidation?.blocked || def.legacyUnmapped || meta.pret_pour_builder === false ||
      meta.non_marchand === true || meta.mj_seul === true ||
      ["validee_mj_generation_manuelle","archive_source_rapprochee_generation_mj"].includes(meta.statut) ||
      (meta.etiquettes?.includes("generation_mj") && meta.etiquettes?.includes("hors_stock")) ||
      meta.parametres_encore_provisoires?.length>0)
    throw new Error("Référence non livrable en commerce : "+key);
  if (!Object.hasOwn(TEMPLATE_KEYS,def.kind) || TEMPLATE_KEYS[def.kind] !== def.templateKey ||
      !def.props || typeof def.props !== "object" || Array.isArray(def.props))
    throw new Error("Définition ou type de template incohérent : "+key);
  const fields=DELIVERY_FIELDS[def.kind],p=def.props;
  const missing=[
    ...fields.text.filter(k=>typeof p[k]!=="string"||!p[k].trim()),
    ...fields.numeric.filter(k=>!["number","string"].includes(typeof p[k]) ||
      String(p[k]).trim()==="" || !Number.isFinite(Number(p[k])) || Number(p[k])<0)
  ];
  if(missing.length)throw new Error("Données de livraison manquantes ou invalides : "+missing.join(", "));
  const t=template(def.templateKey);
  if (!t) throw new Error("Template canonique introuvable : "+def.templateKey);
  const quantityField=def.kind==="resource"?"H0D_Ressource_Quantite":
    def.kind==="object"?"H0D_Objet_Quantite":null;
  const prepared=prepareDefinition(def);
  return {def,t,quantityField,prepared};
}
/** Audit de disponibilité sans création de document, utilisable par H0D Loot. */
function checkActorDelivery(key) {
  try{requireActorDeliveryDefinition(key);return {ok:true};}
  catch(error){return {ok:false,reason:String(error?.message||error)};}
}

function deliveryValueMatches(actual,expected) {
  if(actual===expected)return true;
  if(expected && typeof expected==="object"){
    if(!actual || typeof actual!=="object" || Array.isArray(actual)!==Array.isArray(expected))return false;
    return Object.entries(expected).every(([k,v])=>Object.hasOwn(actual,k)&&deliveryValueMatches(actual[k],v));
  }
  if((typeof actual==="number"&&typeof expected==="string")||
     (typeof actual==="string"&&typeof expected==="number")){
    return String(actual).trim()!==""&&String(expected).trim()!==""&&
      Number.isFinite(Number(actual))&&Number(actual)===Number(expected);
  }
  return false;
}

/** Livraison directe : aucun prototype du monde n'est créé, déplacé ou modifié.
 * Le stock commercial fixe le nombre d'unités, pas le conditionnement par défaut.
 * Chaque achat crée une nouvelle pile, afin de préserver l'état des piles existantes.
 */
async function createActorItems(key, actor, {units=1}={}) {
  if (!game.user?.isGM) throw new Error("Livraison canonique réservée au MJ.");
  if (actor?.documentName !== "Actor" || !actor.createEmbeddedDocuments || !actor.deleteEmbeddedDocuments)
    throw new Error("Inventaire destinataire invalide.");
  if (!Number.isSafeInteger(units) || units < 1) throw new Error("Quantité de livraison invalide.");
  const {def,t,quantityField,prepared}=requireActorDeliveryDefinition(key);
  const count=quantityField?1:units;
  if (count>100) throw new Error("Livraison de plus de 100 équipements distincts refusée.");
  const created=[];
  try {
    for(let i=0;i<count;i++){
      const data=itemCreateData(def,{prepared});
      delete data.folder;
      const [item]=await actor.createEmbeddedDocuments("Item",[data]);
      if(!item) throw new Error("Création d'Item non confirmée : "+key);
      created.push(item);
      await applyDefinition(item,def,prepared);
      const changes={};
      const props=item.system?.props??{};
      if(quantityField) changes["system.props."+quantityField]=String(units);
      if(Object.hasOwn(props,"H0D_Stockage")) changes["system.props.H0D_Stockage"]="PJ";
      for(const field of ["H0D_Arme_Equipee","H0D_Arme_Active","H0D_Armure_Active","H0D_Objet_Actif","H0D_Objet_Munition_Active"])
        if(Object.hasOwn(props,field))changes["system.props."+field]=false;
      // Foundry/CSB may mutate or expand the update payload in-place (e.g. _id
      // or system). Capture the intended props before handing it to update().
      // Never derive expected catalogue keys from a returned update payload.
      const expected=clone(prepared.props);
      for(const [field,value] of Object.entries(changes)){
        const key=field.slice("system.props.".length);
        if(!field.startsWith("system.props.")||!key)
          throw new Error("Champ de livraison interne invalide : "+JSON.stringify(field));
        expected[key]=clone(value);
      }
      if(Object.keys(changes).length) await item.update(changes);
      const mismatches=[];
      for(const [field,value] of Object.entries(expected)){
        const actual=item.system?.props?.[field];
        if(!deliveryValueMatches(actual,value))
          mismatches.push({field,expected:value,actual});
      }
      if(mismatches.length){
        console.warn("H0D Equipment Builder | écart livraison",{
          reference:key,actor:actor.name,item:item.name,mismatches
        });
        throw new Error("Propriétés non conformes après création : "+
          mismatches.map(({field})=>JSON.stringify(field)).join(", "));
      }
      const raw=typeof item.toObject==="function"?item.toObject().system?.props:item.system?.props;
      const missingInputs=Object.keys(prepared.props).filter(k=>!Object.hasOwn(raw??{},k));
      if(def.kind==="resource" && raw?.H0D_Stockage!=="PJ")
        throw new Error("Stockage Ressource non persisté après livraison : "+key);
      if(missingInputs.length)throw new Error("Propriétés non persistées après livraison : "+missingInputs.join(", "));
      if(item.system?.template!==t.id || Number(item.system?.templateSystemUniqueVersion)!==templateVersion(t) ||
          item.getFlag(MODULE_ID,"catalogKey")!==key ||
          (quantityField && Number(item.system?.props?.[quantityField])!==units))
        throw new Error("Contrôle de livraison non conforme : "+key);
    }
    return created;
  }catch(error){
    if(created.length){
      try{await actor.deleteEmbeddedDocuments("Item",created.map(item=>item.id));}
      catch(rollback){throw new Error(String(error?.message||error)+" ; retrait des Items créés impossible, intervention MJ nécessaire : "+String(rollback?.message||rollback));}
    }
    throw error;
  }
}

function shuffle(values) {
  const arr = values.slice();
  for (let i=arr.length-1; i>0; i--) {
    const j = Math.floor(Math.random() * (i+1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function selectStockCandidates({origin="*", kind="*", count=6}={}) {
  let candidates = stockEligibleDefinitions().filter(d =>
    (origin === "*" || d.originKey === origin) &&
    (kind === "*" || d.kind === kind)
  );

  if (!candidates.length) return [];

  const result = [];
  let pool = [];
  while (result.length < count) {
    if (!pool.length) pool = shuffle(candidates);
    result.push(clone(pool.pop()));
  }
  return result;
}

function timestampLabel() {
  const d = new Date();
  const pad = n => String(n).padStart(2,"0");
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}h${pad(d.getMinutes())}`;
}

function matchStockItems(plans,docs,stockId) {
  if(docs.length!==plans.length)throw new Error("H0D : stock créé partiellement ; diagnostic MJ requis.");
  const byIndex=new Map(),ids=new Set();
  for(const doc of docs){
    const i=doc.getFlag(MODULE_ID,"copyIndex");
    const plan=Number.isInteger(i)?plans[i-1]:null;
    if(!plan || byIndex.has(i) || !doc.id || ids.has(doc.id) ||
        doc.getFlag(MODULE_ID,"stockId")!==stockId ||
        doc.getFlag(MODULE_ID,"catalogKey")!==plan.def.key ||
        doc.getFlag(MODULE_ID,"kind")!==plan.def.kind)
      throw new Error("H0D : identité de stock incohérente ; diagnostic MJ requis.");
    byIndex.set(i,doc);ids.add(doc.id);
  }
  return plans.map((plan,i)=>({doc:byIndex.get(i+1),plan}));
}

async function buildStock({origin="caravanes-libres", kind="*", count=6, label=""}={}) {
  const state = templateState();
  if (!state.ok) throw new Error(state.message);

  count = Math.max(1, Math.min(30, Number(count) || 6));
  const defs = selectStockCandidates({origin, kind, count});
  if (!defs.length) throw new Error("Aucun équipement ne correspond aux filtres du stock.");

  const plans=defs.map(def=>({def,prepared:prepareDefinition(def)}));
  const root = await ensureItemFolder(STOCK_ROOT_FOLDER);
  const originLabel = origin === "*"
    ? "Stock mixte"
    : (defs[0]?.origin || origin);
  const folder = await ensureItemFolder(
    label?.trim() || `${originLabel} — ${timestampLabel()}`,
    root.id
  );

  const stockId = foundry.utils.randomID();
  const payload=plans.map(({def,prepared},index)=>
    itemCreateData(def,{folderId:folder.id,stockId,copyIndex:index+1,prepared}));
  const docs=await Item.implementation.createDocuments(payload);
  const matched=matchStockItems(plans,docs,stockId);
  for(const {doc,plan} of matched)await applyDefinition(doc,plan.def,plan.prepared);

  const rows = docs.map(doc => `<li>@UUID[${doc.uuid}]{${esc(doc.name)}}</li>`).join("");
  await ChatMessage.create({
    speaker:{alias:"H0D Equipment Builder"},
    content:`<h2>Stock généré — ${esc(originLabel)}</h2><p>${docs.length} équipement(s)</p><ul>${rows}</ul>`
  });

  return {folder, items:docs, stockId};
}

async function buildValidationCatalog() {
  const state = templateState();
  if (!state.ok) throw new Error(state.message);

  const candidates=stockEligibleDefinitions();
  const existing=Array.from(game.items??[]).filter(i=>i.getFlag(MODULE_ID,"validationReference")===true);
  let skipped=0,created=0;
  const plans=[];
  for(const def of candidates){
    const matches=existing.filter(i=>i.getFlag(MODULE_ID,"catalogKey")===def.key);
    if(matches.length>1)throw new Error("H0D P0 : plusieurs références de validation pour "+def.key);
    if(matches.length){skipped++;continue;}
    plans.push({def,prepared:prepareDefinition(def)});
  }
  const root=await ensureItemFolder(REFERENCE_FOLDER);
  for(const {def,prepared} of plans){
    const data=itemCreateData(def,{folderId:root.id,prepared});
    data.flags[MODULE_ID].validationReference=true;
    const [item]=await Item.implementation.createDocuments([data]);
    if(!item)throw new Error("Création de référence non confirmée : "+def.key);
    await applyDefinition(item,def,prepared);
    created++;
  }
  return {folder:root,created,updated:0,skipped,total:candidates.length};
}

function catalogOptions() {
  const groups = new Map();
  for (const def of effectiveDefinitions().filter(d=>d.catalogue?.pret_pour_builder!==false)) {
    const group = `${def.origin} — ${def.kindLabel || KIND_LABELS[def.kind] || def.kind}`;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(def);
  }

  let html = `<option value="">— Choisir —</option>`;
  for (const [group, defs] of groups.entries()) {
    html += `<optgroup label="${esc(group)}">`;
    for (const d of defs) html += `<option value="${esc(d.key)}">${esc(d.name)}${d.legacyValidation?.blocked?" [portée inconnue — non générable]":d.legacyUnmapped?" [historique à rapprocher]":d.catalogue?.visible_au_stock_standard===false?" [réservé — manuel]":""}</option>`;
    html += `</optgroup>`;
  }
  return html;
}

function originOptions() {
  const origins = new Map();
  for (const d of stockEligibleDefinitions()) origins.set(d.originKey, d.origin);

  let html = `<option value="caravanes-libres">Caravanes Libres</option>`;
  html += `<option value="*">Tout le catalogue</option>`;
  for (const [key,label] of Array.from(origins.entries()).sort((a,b)=>a[1].localeCompare(b[1],"fr"))) {
    if (key === "caravanes-libres") continue;
    html += `<option value="${esc(key)}">${esc(label)}</option>`;
  }
  return html;
}

async function openBuilder() {
  if (!game.user?.isGM) return notify("warn","H0D Equipment Builder est réservé au MJ.");

  const state = templateState();
  const catalogData=effectiveDefinitions();
  const stats = {
    weapon:catalogData.filter(x=>x.kind==="weapon").length,
    armor:catalogData.filter(x=>x.kind==="armor").length,
    object:catalogData.filter(x=>x.kind==="object").length,
    resource:catalogData.filter(x=>x.kind==="resource").length
  };

  await foundry.applications.api.DialogV2.wait({
    window:{title:`H0D Equipment Builder v${MODULE_VERSION}`},
    content:`
      <div class="h0d-equipment-builder" style="display:flex;flex-direction:column;gap:10px;">
        <h2>H0D Equipment Builder <small>v${MODULE_VERSION}</small></h2>
        <p><strong>Templates :</strong> ${state.ok ? "✅" : "❌"} ${esc(state.message)}</p>
        <p>
          <strong>Référentiel :</strong> ${catalogData.length} références —
          ${stats.weapon} armes · ${stats.armor} protections · ${stats.object} objets · ${stats.resource} ressources.
        </p>

        <div class="form-group">
          <label>Mode</label>
          <select name="buildMode">
            <option value="single">Créer un équipement précis</option>
            <option value="stock">Générer un stock de vendeur / caravane</option>
            <option value="validation">Construire le catalogue de validation</option>
          </select>
        </div>

        <hr>

        <div class="form-group">
          <label>Équipement précis</label>
          <select name="catalogKey">${catalogOptions()}</select>
        </div>

        <div class="form-group">
          <label>Si la référence existe déjà</label>
          <select name="existingMode">
            <option value="skip">Créer si absent / conserver si présent</option>
            <option value="update" disabled>Mettre à jour — maintenance suspendue</option>
            <option value="replace" disabled>Recréer — suspendu (P0)</option>
          </select>
        </div>

        <hr>

        <div class="form-group">
          <label>Origine du stock</label>
          <select name="origin">${originOptions()}</select>
        </div>

        <div class="form-group">
          <label>Type de stock</label>
          <select name="kind">
            <option value="*">Tout équipement</option>
            <option value="weapon">Armes</option>
            <option value="armor">Armures / protections</option>
            <option value="object">Objets</option>
            <option value="resource">Ressources</option>
          </select>
        </div>

        <div class="form-group">
          <label>Nombre d’entrées</label>
          <input type="number" name="count" value="6" min="1" max="30">
        </div>

        <div class="form-group">
          <label>Nom du stock (optionnel)</label>
          <input type="text" name="stockLabel" placeholder="Ex. Marchand itinérant — Gorges du Sud">
        </div>

        <p style="opacity:.75">
          Source : ${h0dCatalogueApi()?"H0D Catalogue canonique":"H0D Catalogue INDISPONIBLE — génération interdite"}.
          Les stocks aléatoires excluent les articles réservés et les plans incomplets.
        </p>
        <button type="button" data-h0d-run><i class="fa-solid fa-screwdriver-wrench"></i> Générer</button>
        <p data-h0d-status role="status" aria-live="polite" style="min-height:1.2em;margin:0;opacity:.8">Tu peux créer plusieurs équipements sans fermer cette fenêtre.</p>
      </div>`,
    buttons:[{action:"close",label:"Fermer",icon:"fa-solid fa-xmark"}],
    rejectClose:false,
    render:(_event,dialog)=>{
      const root=dialog.element?.querySelector(".h0d-equipment-builder");
      const button=root?.querySelector("[data-h0d-run]");
      const status=root?.querySelector("[data-h0d-status]");
      if(!button||!status||button.dataset.ready==="1")return;
      button.dataset.ready="1";
      let busy=false;
      button.addEventListener("click",async()=>{
        if(busy)return;
        const form=dialog.element?.querySelector("form");
        if(!form)return;
        const v=Object.fromEntries(new FormData(form).entries());
        busy=true;button.disabled=true;button.textContent="Génération en cours…";
        status.textContent="Opération en cours…";
        try{
          if(v.buildMode==="single"){
            if(!v.catalogKey){status.textContent="Choisis une référence d'équipement.";return;}
            const mode=String(v.existingMode||"skip");
            if(mode==="update"||mode==="replace"){
              const confirmed=await foundry.applications.api.DialogV2.confirm({
                window:{title:"H0D Équipement — Confirmation"},
                content:"<p>Cette action modifie ou recrée une référence d'équipement existante. Confirmer ?</p>",
                yes:{label:"Confirmer",icon:"fa-solid fa-triangle-exclamation"},no:{label:"Annuler"}
              });
              if(!confirmed){status.textContent="Modification annulée.";return;}
            }
            const item=await buildReferenceItem(String(v.catalogKey),{mode});
            item?.sheet?.render(true);
            status.textContent=item?"Équipement prêt : "+item.name+". Choisis le suivant.":"Action terminée.";
            if(item)notify("info","Équipement prêt : "+item.name);
          }else if(v.buildMode==="stock"){
            const stock=await buildStock({
              origin:String(v.origin||"caravanes-libres"),kind:String(v.kind||"*"),
              count:Number(v.count||6),label:String(v.stockLabel||"")
            });
            status.textContent="Stock créé : "+stock.items.length+" équipements. Tu peux continuer.";
            notify("info","Stock créé : "+stock.items.length+" équipement(s).");
          }else if(v.buildMode==="validation"){
            const confirmed=await foundry.applications.api.DialogV2.confirm({
              window:{title:"H0D — Catalogue de validation"},
              content:"<p>Créer les références de validation manquantes ? Les références existantes sont conservées.</p>",
              yes:{label:"Confirmer"},no:{label:"Annuler"}
            });
            if(!confirmed){status.textContent="Opération annulée.";return;}
            const report=await buildValidationCatalog();
            status.textContent="Catalogue : "+report.total+" références ("+report.created+" créées, "+report.skipped+" conservées).";
            notify("info",status.textContent);
          }else status.textContent="Choisis un mode de génération valide.";
        }catch(err){
          console.error(MODULE_ID+" | génération persistante",err);
          status.textContent="Erreur : "+(err?.message??err);
          notify("error","H0D Equipment Builder : "+(err?.message??err));
        }finally{
          busy=false;button.disabled=false;
          button.innerHTML='<i class="fa-solid fa-screwdriver-wrench"></i> Générer';
        }
      });
    }
  });
}

async function ensureLauncherMacro() {
  return ensureManagedLauncherMacro({
    moduleId:MODULE_ID,
    name:"H0D — Générateur équipement",
    command:"game.h0dEquipmentBuilder.open();",
    img:"icons/svg/chest.svg",
    notify:notify
  });
}

Hooks.once("ready", async () => {
  const api = {
    open:openBuilder,
    buildItem:buildReferenceItem,
    createActorItems,
    checkActorDelivery,
    buildStock,
    buildValidationCatalog,
    registerDefinition,
    registerDefinitions,
    getDefinition,
    getReferenceCatalog,
    getStandardStockDefinitions:stockEligibleDefinitions,
    catalogueBridgeStatus,
    getValidationReferences,
    catalog:CATALOG,
    templateState,
    version:MODULE_VERSION
  };

  const mod = game.modules.get(MODULE_ID);
  if (mod) mod.api = api;
  game.h0dEquipmentBuilder = api;

  await ensureLauncherMacro();

  if (game.user?.isGM) {
    console.log(`${MODULE_ID} | v${MODULE_VERSION} prêt — lecture directe de H0D Catalogue.`);
  }
});
