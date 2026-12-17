import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {
  disciplineEmail, normalizeDiscipline, progressDisciplineId,
  progressGroupId, progressStorageIds, upsertProgressEntries, mergeProgressDocuments,
  shutdownIdOf, canWriteShutdown,
} from "../public/firebase-sync-core.mjs";

const source = await readFile(new URL("../public/shared-sync.js", import.meta.url), "utf8");
const saveSource = source.slice(source.indexOf("  async function saveDisciplineProgress("), source.indexOf("  function wrapSaver("));

function entry(id, time = "2026-11-10T12:00:00.000Z", progresso = 10) {
  return { activityId: id, disciplineKey: "OPERACAO", editorEmail: "operacao@ka-paradas.app", updatedAt: time, progresso };
}

function harness(documents) {
  const context = vm.createContext({
    console, window: { activities: [{ id: "NEW", disciplina: "Operação" }] },
    normalizeDiscipline, disciplineEmail, progressStorageIds, progressGroupId, upsertProgressEntries,
    shutdownIdOf, canWriteShutdown, hasServerState:true, requireFreshState:false, remoteStateData:{}, stateRef:"state",
    operator: true, disciplineEditor: false, disciplineSession: null, operatorName: "Teste",
    editorSessionId: "regression-test", progressSchema: 4, disciplineProgressRef: "v4",
    progressGroupsRef: "v3", legacyProgressRef: "v2", db: {}, remoteProgress: new Map(),
    progressRevision: 0, lastRemoteSignature: "", setStatus() {}, timeLabel: () => "12:00",
    doc: (collection, id) => `${collection}/${id}`, serverTimestamp: () => "SERVER_TIME",
    runTransaction: async (_db, action) => action({
      get: async (id) => ({ exists: () => documents.has(id), data: () => id === "state" ? {} : documents.get(id) }),
      set: (id, value) => {
        assert.ok(value.entries.length <= 1000, "deployed rules reject >1000 entries");
        assert.ok(Buffer.byteLength(JSON.stringify(value)) < 1048576, "Firestore document limit");
        documents.set(id, structuredClone(value));
      },
    }),
  });
  vm.runInContext(saveSource, context);
  return context.saveDisciplineProgress;
}

test("saves the 1001st advance without changing the full historical document", async () => {
  const original = { entries: Array.from({ length: 1000 }, (_, i) => entry(`OLD-${i}`)) };
  const documents = new Map([[`v4/${progressDisciplineId("Operação")}`, structuredClone(original)]]);
  await harness(documents)("NEW", { progresso: 75, updatedBy: "Teste" });
  assert.deepEqual(documents.get("v4/OPERACAO"), original);
  const shardId = progressStorageIds("Operação", "NEW")[0];
  assert.equal(documents.get(`v4/${shardId}`).entries[0].progresso, 75);
  assert.equal(mergeProgressDocuments(new Map([...documents].map(([id, value]) => [id.slice(3), value])), 4).size, 1001);
});

test("overflows a full block into an individual document and reuses it on later edits", async () => {
  const [shard, dedicated] = progressStorageIds("Operação", "NEW");
  const full = { entries: Array.from({ length: 200 }, (_, i) => entry(`BLOCK-${i}`)) };
  const documents = new Map([[`v4/${shard}`, structuredClone(full)]]);
  const save = harness(documents);
  await save("NEW", { progresso: 25 });
  assert.deepEqual(documents.get(`v4/${shard}`), full);
  assert.equal(documents.get(`v4/${dedicated}`).entries[0].progresso, 25);
  documents.set(`v4/${shard}`, { entries: [] });
  await save("NEW", { progresso: 60 });
  assert.equal(documents.get(`v4/${dedicated}`).entries[0].progresso, 60);
  assert.equal(documents.get(`v4/${shard}`).entries.length, 0);
});

test("uses UTF-8 bytes to bound blocks containing long observations", () => {
  const entries = Array.from({ length: 40 }, (_, i) => ({ ...entry(`A-${i}`), obs: "測".repeat(4000) }));
  assert.equal(upsertProgressEntries(entries, entry("NEW")), null);
  assert.ok(upsertProgressEntries([], { ...entry("NEW"), obs: "測".repeat(4000) }));
});

test("latest advance wins across history and blocks regardless of query order", () => {
  const old = { entries: [entry("A", "2026-11-10T12:00:00Z", 10), entry("B")] };
  const recent = { entries: [entry("A", "2026-11-11T12:00:00Z", 80)] };
  const pairs = [["OPERACAO", old], ["OPERACAO--part-01", recent]];
  for (const values of [pairs, [...pairs].reverse()]) {
    const merged = mergeProgressDocuments(new Map(values), 4);
    assert.equal(merged.get("A").progresso, 80);
    assert.ok(merged.has("B"));
  }
  // Updating an unrelated row in the historical document cannot revert A.
  old.updatedAt = { toMillis: () => Date.parse("2026-11-12T12:00:00Z") };
  assert.equal(mergeProgressDocuments(new Map(pairs), 4).get("A").progresso, 80);
});
