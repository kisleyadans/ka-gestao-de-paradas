import assert from "node:assert/strict";
import test from "node:test";

const project = "demo-ka-paradas";
const authOrigin = "http://127.0.0.1:9099";
const databaseOrigin = "http://127.0.0.1:8080";
const database = "projects/" + project + "/databases/(default)";
const namespace = database + "/documents/";
const statePath = "ka_free_state_v2/current";
const bucketPath = "ka_free_activity_buckets_v2/01";
const activityId = "ATV-01";
const progressPath = "ka_shutdown_progress_v5/" + activityId;

function field(value) {
  if (typeof value === "string") return { stringValue: value };
  if (typeof value === "boolean") return { booleanValue: value };
  if (Number.isInteger(value)) return { integerValue: String(value) };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(field) } };
  return { mapValue: { fields: documentFields(value) } };
}

function documentFields(value) {
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, field(item)]));
}

function write(path, data) {
  return {
    update: { name: namespace + path, fields: documentFields({
      updatedBy: "Teste local", editorSessionId: "emulator-session", ...data,
    }) },
    updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
  };
}

async function createUser(email) {
  const result = await fetch(authOrigin + "/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(email ? { email, password: "only-for-emulator", returnSecureToken: true } : { returnSecureToken: true }),
  });
  const body = await result.json();
  assert.equal(result.ok, true, JSON.stringify(body.error || {}));
  return body;
}

async function commit(user, writes, expected = 200) {
  const result = await fetch(databaseOrigin + "/v1/" + database + "/documents:commit", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(user ? { Authorization: "Bearer " + user.idToken } : {}),
    },
    body: JSON.stringify({ writes }),
  });
  const body = await result.json();
  assert.equal(result.status, expected, JSON.stringify(body.error || {}));
}

test("as regras isolam a nova parada e mantêm o acesso legado até a troca", async () => {
  const administrator = await createUser("operador@ka-paradas.app");
  const legacyEditor = await createUser("eletrica@ka-paradas.app");
  const anonymousEditor = await createUser();
  const otherDevice = await createUser();
  const legacyState = { revision: 1, progressSchema: 4, baseState: {} };
  const state = { ...legacyState, revision: 2, shutdownId: "nova-parada", mutationId: "troca-1", progressSchema: 5 };
  const bucket = {
    shutdownId: state.shutdownId,
    activityIndex: { [activityId]: "ELETRICA" },
    revision: 2,
    entries: [{ id: activityId, activity: { disciplina: "Elétrica" } }],
  };
  const legacyProgress = {
    activityId, disciplineKey: "ELETRICA", disciplineName: "Elétrica",
    editorEmail: "eletrica@ka-paradas.app", progresso: 20, status: "Em andamento",
    obs: "", inicioReal: "", terminoReal: "",
  };
  const progress = {
    ...legacyProgress, shutdownId: state.shutdownId, bucketId: "01", editorUid: anonymousEditor.localId,
  };

  await commit(administrator, [write(statePath, legacyState), write(bucketPath, { entries: [], revision: 1 })]);
  await commit(legacyEditor, [write("ka_discipline_progress_v2/" + activityId, legacyProgress)]);
  await commit(anonymousEditor, [write(progressPath, progress)], 403);

  await commit(administrator, [write(statePath, state), write(bucketPath, bucket)]);
  await commit(legacyEditor, [write("ka_discipline_progress_v2/" + activityId, legacyProgress)], 403);
  await commit(administrator, [write(statePath, { ...state, revision: 3 })], 403);
  await commit(administrator, [write(bucketPath, { entries: [], revision: 3 })], 403);
  await commit(anonymousEditor, [write(bucketPath, bucket)], 403);
  await commit(null, [write(progressPath, progress)], 403);
  await commit(anonymousEditor, [write(progressPath, { ...progress, disciplineKey: "MECANICA" })], 403);
  await commit(anonymousEditor, [write(progressPath, { ...progress, shutdownId: "parada-anterior" })], 403);
  await commit(anonymousEditor, [write(progressPath, { ...progress, editorUid: otherDevice.localId })], 403);

  await commit(anonymousEditor, [write(progressPath, progress)]);
  await commit(otherDevice, [write(progressPath, { ...progress, editorUid: otherDevice.localId, progresso: 70 })]);
  const observed = await fetch(databaseOrigin + "/v1/" + namespace + progressPath);
  assert.equal(observed.ok, true);
  assert.equal((await observed.json()).fields.progresso.integerValue, "70");

  const emptyState = { ...state, revision: 3, mutationId: "troca-2", resetting: true, shutdownId: "parada-seguinte" };
  await commit(administrator, [
    write(statePath, emptyState),
    write(bucketPath, { ...bucket, shutdownId: emptyState.shutdownId, entries: [], activityIndex: {} }),
  ]);
  await commit(anonymousEditor, [write(progressPath, { ...progress, shutdownId: emptyState.shutdownId })], 403);
  await commit(administrator, [{ delete: namespace + progressPath }]);
  await commit(administrator, [write(statePath, { ...emptyState, resetting: false, mutationId: "troca-3" })]);
});

