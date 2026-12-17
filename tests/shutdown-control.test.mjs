import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import vm from "node:vm";
import * as core from "../public/firebase-sync-core.mjs";

const source = await readFile(new URL("../public/shared-sync.js", import.meta.url), "utf8");
const cutoff = (start, end) => source.slice(source.indexOf(start), source.indexOf(end));
const lifecycle = cutoff("  async function clearSharedActivities", "  async function saveActivityChanges");
const fieldProgress = cutoff("  async function saveDisciplineProgress", "  function wrapSaver");

function databaseFixture() {
  const state = "state";
  const databases = ["old", "group", "discipline", "scoped"];
  const documents = new Map([
    [state, {baseState: core.sharedPart({limpezas: [{id:"L1"}]}), revision: 1, progressSchema:4}],
    ...databases.map(name => [name + "/past", {progresso: 100}]),
  ]);
  for (let i = 0; i < core.BUCKET_COUNT; i++) {
    documents.set("buckets/" + String(i).padStart(2, "0"), {entries:[], revision:1});
  }
  const id = "ATV-01";
  documents.get("buckets/" + core.bucketId(id)).entries.push({id, activity:{ id, disciplina:"Elétrica", progresso:100 }});
  const read = ref => ({id:ref.split("/").at(-1), ref, exists:()=>documents.has(ref), data:()=>documents.get(ref)});
  const context = vm.createContext({
    ...core, console: { error() {} }, operator:true, hasServerState:true, requireFreshState:false,
    saving:false, dirty:false, pendingActivitySave:false, refreshing:false,
    operatorName:"PCM", editorSessionId:"editor", crypto:{randomUUID},
    remoteStateData:documents.get(state), stateRef:state, bucketsRef:"buckets", legacyProgressRef:databases[0],
    progressGroupsRef:databases[1], disciplineProgressRef:databases[2], scopedProgressRef:databases[3], db:{},
    progressSchema:5, disciplineEditor:false, disciplineSession:null, remoteProgress:new Map(), progressRevision:0,
    lastRemoteSignature:"", createEditorSessionId:()=> "field", setStatus(){}, timeLabel:()=> "14:00",
    auth:{currentUser:{uid:"anon"}}, window:{activities:[]},
    doc:(parent,id)=>parent+"/"+id, query:parent=>parent, limit:n=>n, serverTimestamp:()=>new Date().toISOString(),
    getDocsFromServer: async parent=>{
      const docs = [...documents.keys()].filter(key=>key.startsWith(parent+"/")).map(read);
      return {empty:!docs.length, forEach:fn=>docs.forEach(fn)};
    },
    runTransaction: async (_db, action)=>{
      const ops = [];
      const result = await action({
        get: async ref=>read(ref),
        set: (ref,value)=>ops.push(()=>documents.set(ref,JSON.parse(JSON.stringify(value)))),
        delete: ref=>ops.push(()=>documents.delete(ref)),
      });
      ops.forEach(op=>op());
      return result;
    },
  });
  context.refreshFromServer = async ()=>{
    context.remoteStateData = documents.get(state);
    return true;
  };
  vm.runInContext(lifecycle + fieldProgress, context);
  return { context, documents, databases, id };
}

test("limpeza remove avanços das quatro coleções, zera dados e bloqueia sessão anterior", async () => {
  const {context, documents, databases, id} = databaseFixture();
  await context.clearSharedActivities();
  const newState = documents.get("state");
  assert.ok(newState.shutdownId);
  assert.equal(newState.resetting,false);
  assert.deepEqual(newState.baseState, core.sharedPart({}));
  assert.ok([...documents].filter(([ref])=>ref.startsWith("buckets/")).every(([,doc])=>doc.entries.length===0));
  assert.ok(databases.every(name=>![...documents.keys()].some(key=>key.startsWith(name+"/"))));
  assert.equal(core.canWriteShutdown(newState, ""),false);
  context.window.activities = [{id,disciplina:"Elétrica"}];
  await assert.rejects(context.saveDisciplineProgress(id,{progresso:90},""), /parada ativa/);
  assert.equal(documents.has("scoped/"+id),false);
});

test("restaura JSON numa base vazia e grava avanço na nova geração", async () => {
  const {context, documents, id} = databaseFixture();
  await context.clearSharedActivities();
  const activity = {id,disciplina:"Elétrica",progresso:0};
  const backup = {activities:[activity], contatos:[{id:"c", nome:"João"}], desbloqueios:[{id:"d"}], limpezas:[{id:"l"}], shutdownControl:[{id:"m"}]};
  assert.equal(await context.restoreShutdownBackup(backup), true);
  const state = documents.get("state");
  assert.deepEqual(state.baseState.contatos, backup.contatos);
  assert.deepEqual(state.baseState.limpezas, backup.limpezas);
  assert.deepEqual(state.baseState.desbloqueios, backup.desbloqueios);
  assert.deepEqual(state.baseState.shutdownControl, backup.shutdownControl);
  assert.equal(documents.get("buckets/" + core.bucketId(id)).activityIndex[id],"ELETRICA");
  await assert.rejects(context.restoreShutdownBackup(backup),/vazia/);
  context.operator = false;
  context.disciplineEditor = true;
  context.disciplineSession = {email:core.disciplineEmail("Elétrica"),key:"ELETRICA",name:"Elétrica"};
  context.window.activities = [activity];
  await context.saveDisciplineProgress(id,{progresso:45});
  const progress = documents.get("scoped/"+id);
  assert.equal(progress.progresso,45);
  assert.equal(progress.editorUid,"anon");
  assert.equal(core.progressMatchesShutdown(activity,progress,state.shutdownId),true);
  assert.equal(core.progressMatchesShutdown(activity,{...progress,shutdownId:"old"},state.shutdownId),false);
  assert.throws(()=>core.validateShutdownBackup({activities:[activity,activity]}),/repetidos/);
});

test("janela inclui atividade que cruza a virada e exclui cronograma anterior", () => {
  const window = {start:"2026-11-30T22:00:00-03:00",finish:"2026-12-03T22:00:00-03:00"};
  assert.equal(core.activityInShutdownWindow({inicio:"2026-11-30T20:00:00-03:00",termino:"2026-12-01T02:00:00-03:00"},window),true);
  assert.equal(core.activityInShutdownWindow({inicio:"2026-11-20T20:00:00-03:00",termino:"2026-11-22T02:00:00-03:00"},window),false);
});

test("prevê o impacto de uma frente de outra área no marco de retorno", () => {
  const activities = [
    {id:"A", area:"Hidráulica", inicio:"2026-12-16T14:00:00-03:00", termino:"2026-12-16T18:00:00-03:00", inicioReal:"2026-12-16T14:00:00-03:00", progresso:25},
    {id:"B", area:"Elétrica", inicio:"2026-12-16T18:00:00-03:00", termino:"2026-12-16T22:00:00-03:00", predecessoras:[{id:"A",tipo:"TI"}]},
  ];
  const now = Date.parse("2026-12-16T16:00:00-03:00");
  const forecast = core.forecastShutdownActivities(activities,[{type:"readiness",activityId:"A",remainingMinutes:180}],now);
  assert.equal(forecast.get("B").finish, Date.parse("2026-12-16T23:00:00-03:00"));
  assert.equal(forecast.get("B").driverId,"A");
  const cycle = [{...activities[0], predecessoras:[{id:"B",tipo:"TI"}]},activities[1]];
  assert.equal(core.forecastShutdownActivities(cycle,[],now).size,0);
});

