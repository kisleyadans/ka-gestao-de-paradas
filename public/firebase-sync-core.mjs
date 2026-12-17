export const BUCKET_COUNT = 16;
export const PROGRESS_GROUP_BUCKETS = 8;

export const ACTIVITY_PROGRESS_FIELDS = [
  "progresso",
  "status",
  "obs",
  "inicioReal",
  "terminoReal",
  "updatedBy",
  "updatedAt",
];

export const SHARED_KEYS = [
  "schema",
  "bloqueios",
  "limpezas",
  "desbloqueios",
  "desbloqueioBaseName",
  "shutdownControl",
  "meetingPlan",
  "progressSnapshots",
  "contatos",
  "refTime",
];

export function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

export function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function normalizeActivity(item) {
  const value = item && typeof item === "object" && !Array.isArray(item) ? item : {};
  return clone({
    ...value,
    id: String(value.id || "").trim(),
    extraEscopo: value.extraEscopo || "Não",
    caminhoCritico: value.caminhoCritico || "Não",
    autoProgress: false,
  });
}

export function normalizeDiscipline(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().trim();
}

export function disciplineEmail(value) {
  const slug = normalizeDiscipline(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
  return slug ? `${slug}@ka-paradas.app` : "";
}

export function isAuthorizedDisciplineProgress(activity, progress) {
  if (!activity || !progress) return false;
  return String(progress.activityId) === String(activity.id)
    && progress.disciplineKey === normalizeDiscipline(activity.disciplina)
    && progress.editorEmail === disciplineEmail(activity.disciplina);
}

export function sharedPart(value) {
  const state = value && typeof value === "object" ? value : {};
  return {
    schema: typeof state.schema === "string" ? state.schema : "ka_gestao_paradas_v2",
    activities: [],
    bloqueios: Array.isArray(state.bloqueios) ? clone(state.bloqueios) : [],
    limpezas: Array.isArray(state.limpezas) ? clone(state.limpezas) : [],
    desbloqueios: Array.isArray(state.desbloqueios) ? clone(state.desbloqueios) : [],
    desbloqueioBaseName: typeof state.desbloqueioBaseName === "string" ? state.desbloqueioBaseName : "",
    shutdownControl: Array.isArray(state.shutdownControl) ? clone(state.shutdownControl) : [],
    meetingPlan: Array.isArray(state.meetingPlan) ? clone(state.meetingPlan) : [],
    progressSnapshots: Array.isArray(state.progressSnapshots) ? clone(state.progressSnapshots.slice(-500)) : [],
    contatos: Array.isArray(state.contatos) ? clone(state.contatos) : [],
    refTime: typeof state.refTime === "string" ? state.refTime : "",
  };
}

export function shutdownIdOf(data) {
  return data?.shutdownId || "";
}

export function canWriteShutdown(data, expectedId) {
  return Boolean(data && !data.resetting && shutdownIdOf(data) === expectedId);
}

export function shutdownActivityIndex(entries) {
  return Object.fromEntries(entries.map(({ id, activity }) => [id, normalizeDiscipline(activity.disciplina)]));
}

export function progressMatchesShutdown(activity, progress, shutdownId) {
  return isAuthorizedDisciplineProgress(activity, progress) && shutdownIdOf(progress) === shutdownId;
}

export function activityInShutdownWindow(activity, window) {
  if (!window?.start || !window?.finish) return true;
  const start = Date.parse(activity.inicio);
  const finish = Date.parse(activity.termino);
  if (!Number.isFinite(start) || !Number.isFinite(finish)) return false;
  return finish >= Date.parse(window.start) && start <= Date.parse(window.finish);
}

export function validateShutdownBackup(input) {
  if (!input || !Array.isArray(input.activities)) throw new Error("JSON sem uma lista de atividades.");
  const ids = new Set();
  const activities = input.activities.map((activity) => {
    const id = typeof activity?.id === "string" ? activity.id : "";
    if (!id || id !== id.trim() || id.length > 160 || id === "." || id === ".." || id.includes("/") || ids.has(id)) {
      throw new Error("O JSON tem identificadores inválidos ou repetidos.");
    }
    ids.add(id);
    return normalizeActivity(activity);
  });
  return { ...sharedPart(input), activities };
}

export function bucketId(id) {
  const text = String(id || "");
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return String((hash >>> 0) % BUCKET_COUNT).padStart(2, "0");
}

export function progressGroupId(disciplineKey, activityId) {
  const key = normalizeDiscipline(disciplineKey).replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "SEM-DISCIPLINA";
  const text = String(activityId || "");
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const bucket = String((hash >>> 0) % PROGRESS_GROUP_BUCKETS).padStart(2, "0");
  return `${key}--${bucket}`;
}

// Modo economico v4: todos os avancos de uma disciplina ficam em um unico
// documento. Isso limita o painel a poucos documentos, mesmo com centenas de
// atividades, e permite que varias atualizacoes feitas entre duas consultas
// sejam recebidas como uma unica leitura por disciplina.
export function progressDisciplineId(disciplineKey) {
  return encodeURIComponent(normalizeDiscipline(disciplineKey) || "SEM_DISCIPLINA");
}

// Keep the original v4 document as history. New writes use bounded blocks in
// the same collection, so the existing deployed rules continue to apply.
export function progressStorageIds(disciplineKey, activityId) {
  const prefix = progressDisciplineId(disciplineKey);
  return [
    `${prefix}--part-${bucketId(activityId)}`,
    `${prefix}--activity-${encodeURIComponent(String(activityId))}`,
  ];
}

export function upsertProgressEntries(currentEntries, value) {
  const entries = new Map((Array.isArray(currentEntries) ? currentEntries : [])
    .filter((entry) => entry?.activityId)
    .map((entry) => [String(entry.activityId), entry]));
  entries.set(String(value.activityId), value);
  const result = Array.from(entries.values());
  // Leave ample room below Firestore's document byte limit and rule count.
  if (result.length > 200 || new TextEncoder().encode(JSON.stringify(result)).length > 450000) return null;
  return result;
}

export function mergeProgressDocuments(documents, schema) {
  const latest = new Map();
  const versions = new Map();
  for (const [id, data] of documents) {
    const entries = schema >= 3 && schema < 5 ? (Array.isArray(data.entries) ? data.entries : []) : [data];
    const documentTime = data.updatedAt?.toMillis?.() || Date.parse(data.updatedAt) || 0;
    for (const value of entries) {
      if (!value?.activityId) continue;
      const activityId = String(value.activityId);
      const entryTime = value.updatedAt?.toMillis?.() || Date.parse(value.updatedAt) || documentTime;
      const version = { time: entryTime, shard: id.includes("--part-") || id.includes("--activity-"), id };
      const previous = versions.get(activityId);
      if (!previous || version.time > previous.time
        || (version.time === previous.time && Number(version.shard) > Number(previous.shard))
        || (version.time === previous.time && version.shard === previous.shard && id > previous.id)) {
        latest.set(activityId, value);
        versions.set(activityId, version);
      }
    }
  }
  return latest;
}

export function buildBuckets(items) {
  const buckets = new Map();
  (Array.isArray(items) ? items : []).forEach((item, position) => {
    const activity = normalizeActivity(item);
    if (!activity.id) return;
    const id = bucketId(activity.id);
    if (!buckets.has(id)) buckets.set(id, []);
    buckets.get(id).push({ id: activity.id, activity, position, revision: 1 });
  });
  return buckets;
}

export function collectActivityChanges(currentItems, baselineEntries) {
  const baseline = baselineEntries instanceof Map ? baselineEntries : new Map();
  const current = new Map();
  (Array.isArray(currentItems) ? currentItems : []).forEach((activity, position) => {
    const normalized = normalizeActivity(activity);
    if (normalized.id) current.set(normalized.id, { activity: normalized, position });
  });
  const changes = [];
  current.forEach((entry, id) => {
    const previous = baseline.get(id);
    if (!previous || !same(previous.activity, entry.activity)) {
      changes.push({
        id,
        base: previous ? clone(previous.activity) : null,
        next: clone(entry.activity),
        deleted: false,
        position: entry.position,
      });
    }
  });
  baseline.forEach((previous, id) => {
    if (!current.has(id)) {
      changes.push({ id, base: clone(previous.activity), next: null, deleted: true, position: 0 });
    }
  });
  return changes;
}

function activityWithoutProgress(value) {
  const activity = normalizeActivity(value);
  ACTIVITY_PROGRESS_FIELDS.forEach((field) => delete activity[field]);
  return activity;
}

function hasMeaningfulInitialProgress(value) {
  const activity = normalizeActivity(value);
  const status = normalizeDiscipline(activity.status);
  return Number(activity.progresso || 0) > 0
    || Boolean(status && status !== "NAO INICIADA")
    || Boolean(String(activity.obs || "").trim())
    || Boolean(String(activity.inicioReal || "").trim())
    || Boolean(String(activity.terminoReal || "").trim());
}

// O andamento pertence aos documentos de progresso por disciplina. O bloco
// principal recebe somente o cadastro/planejamento da atividade. Assim uma
// atualizacao de avanco nao reaparece como uma segunda edicao estrutural e nao
// gera conflito falso depois de recarregar ou iniciar uma nova sessao.
export function splitActivityChanges(changes) {
  const structural = [];
  const progress = [];
  (Array.isArray(changes) ? changes : []).forEach((change) => {
    if (!change?.id) return;
    if (change.deleted) {
      structural.push({
        ...clone(change),
        base: change.base ? activityWithoutProgress(change.base) : null,
      });
      return;
    }

    const base = change.base ? normalizeActivity(change.base) : null;
    const next = normalizeActivity(change.next);
    const changedProgressFields = ACTIVITY_PROGRESS_FIELDS
      .filter((field) => !same(base?.[field], next[field]));
    if (changedProgressFields.length > 0 && (base || hasMeaningfulInitialProgress(next))) {
      progress.push({
        id: change.id,
        patch: {
          progresso: Math.max(0, Math.min(100, Number(next.progresso || 0))),
          status: String(next.status || "Não iniciada"),
          obs: String(next.obs || ""),
          inicioReal: String(next.inicioReal || ""),
          terminoReal: String(next.terminoReal || ""),
          updatedBy: String(next.updatedBy || ""),
        },
        fields: changedProgressFields,
      });
    }

    const structuralBase = base ? activityWithoutProgress(base) : null;
    const structuralNext = activityWithoutProgress(next);
    // Uma atividade nova conserva apenas os valores neutros como contingencia
    // para a primeira abertura, antes de existir um documento de progresso.
    if (!base) {
      structuralNext.progresso = 0;
      structuralNext.status = "Não iniciada";
      structuralNext.obs = "";
      structuralNext.inicioReal = "";
      structuralNext.terminoReal = "";
    }
    if (!base || !same(structuralBase, structuralNext)) {
      structural.push({
        ...clone(change),
        base: structuralBase,
        next: structuralNext,
      });
    }
  });
  return { structural, progress };
}

// O retorno em tempo real pode chegar alguns instantes depois da transacao.
// Registre localmente criacoes e exclusoes ja confirmadas para que uma acao
// imediata sobre o mesmo item nao desapareca nesse intervalo.
export function confirmActivityChanges(baselineEntries, changes) {
  const confirmed = new Map(baselineEntries instanceof Map ? baselineEntries : []);
  (Array.isArray(changes) ? changes : []).forEach((change) => {
    const id = String(change?.id || "");
    if (!id) return;
    if (change.deleted) {
      confirmed.delete(id);
    } else if (change.next) {
      const previousRevision = Number(confirmed.get(id)?.revision || 0);
      confirmed.set(id, {
        activity: normalizeActivity(change.next),
        revision: previousRevision + 1,
      });
    }
  });
  return confirmed;
}

export function changedFields(base, next) {
  const keys = new Set([...Object.keys(base || {}), ...Object.keys(next || {})]);
  keys.delete("id");
  return Array.from(keys).filter((key) => !same(base?.[key], next?.[key]));
}

export function applyFields(current, next, fields) {
  const merged = clone(current || {});
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(next || {}, field)) merged[field] = clone(next[field]);
    else delete merged[field];
  }
  return merged;
}

export function mergeActivityChange(currentEntry, change) {
  const current = currentEntry?.activity ? normalizeActivity(currentEntry.activity) : null;
  const base = change.base ? normalizeActivity(change.base) : null;
  const next = change.next ? normalizeActivity(change.next) : null;
  const currentRevision = Number(currentEntry?.revision || 0);

  if (change.deleted) {
    if (!current) return { accepted: true, deleted: true, revision: currentRevision };
    if (!base || !same(current, base)) {
      return { accepted: false, conflict: true, fields: ["__deleted"], current: clone(currentEntry) };
    }
    return { accepted: true, deleted: true, revision: currentRevision + 1 };
  }

  if (!next?.id) return { accepted: false, error: "Atividade sem identificador" };
  if (!current) {
    if (base && Object.keys(base).length > 1) {
      return { accepted: false, conflict: true, fields: ["__deleted"], current: null };
    }
    return {
      accepted: true,
      deleted: false,
      entry: { id: next.id, activity: next, position: change.position, revision: 1 },
    };
  }

  const fields = changedFields(base || { id: next.id }, next);
  // O carimbo muda em toda edição. Duas gravações rápidas do mesmo operador
  // podem ter carimbos diferentes antes de o retorno online atualizar a base
  // local; isso não é um conflito de negócio e deve seguir a última edição.
  const lastWriteWinsFields = new Set([
    "ultimaAtualizacao",
    "updatedAt",
    "updatedBy",
    "editorSessionId",
  ]);
  const overlapping = fields.filter((field) => (
    !lastWriteWinsFields.has(field)
    && !same(current[field], base?.[field])
    && !same(current[field], next[field])
  ));
  if (overlapping.length > 0) {
    return { accepted: false, conflict: true, fields: overlapping, current: clone(currentEntry) };
  }

  const merged = applyFields(current, next, fields);
  const position = Number(change.position ?? currentEntry.position ?? 0);
  const positionChanged = position !== Number(currentEntry.position || 0);
  return {
    accepted: true,
    deleted: false,
    entry: {
      id: next.id,
      activity: normalizeActivity(merged),
      position,
      revision: currentRevision + (fields.length > 0 || positionChanged ? 1 : 0),
    },
  };
}

// Modo de edição exclusiva: como as regras da base permitem somente um posto
// de edição, a ação mais recente desse posto é a fonte definitiva. Isso evita
// falsos conflitos quando a pessoa edita e logo depois exclui o mesmo item.
export function applyExclusiveActivityChange(currentEntry, change) {
  const currentRevision = Number(currentEntry?.revision || 0);
  if (change.deleted) {
    return { accepted: true, deleted: true, revision: currentRevision + (currentEntry ? 1 : 0) };
  }
  const next = change.next ? normalizeActivity(change.next) : null;
  if (!next?.id) return { accepted: false, error: "Atividade sem identificador" };
  const current = currentEntry?.activity ? normalizeActivity(currentEntry.activity) : null;
  const base = change.base ? normalizeActivity(change.base) : null;
  const fields = changedFields(base || { id: next.id }, next);
  const merged = current ? applyFields(current, next, fields) : next;
  return {
    accepted: true,
    deleted: false,
    entry: {
      id: next.id,
      activity: normalizeActivity(merged),
      position: Number(change.position ?? currentEntry?.position ?? 0),
      revision: currentRevision + 1,
    },
  };
}

// A exclusao e uma acao destrutiva confirmada pelo administrador. Ela nao deve
// ser bloqueada por diferencas entre o progresso consolidado (colecao de
// avancos) e a copia estrutural armazenada no bloco da atividade. Edicoes
// comuns feitas por outra sessao continuam usando a mesclagem por campo.
export function resolveActivityChange(currentEntry, change, sameEditorSession = false) {
  if (change?.deleted || sameEditorSession) {
    return applyExclusiveActivityChange(currentEntry, change);
  }
  return mergeActivityChange(currentEntry, change);
}

function changedSharedKeys(base, next) {
  return SHARED_KEYS.filter((key) => !same(base?.[key], next?.[key]));
}

function mergeSnapshots(current, incoming) {
  const rows = [...(Array.isArray(current) ? current : []), ...(Array.isArray(incoming) ? incoming : [])];
  const unique = new Map();
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const key = String(row.t ?? row.time ?? row.timestamp ?? JSON.stringify(row));
    unique.set(key, row);
  }
  return Array.from(unique.values()).slice(-500);
}

function keyedRecords(items) {
  const map = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const id = String(item?.id || "").trim();
    if (!id || map.has(id)) return null;
    map.set(id, clone(item));
  }
  return map;
}

export function mergeKeyedCollection(currentValue, baseValue, nextValue) {
  const current = keyedRecords(currentValue);
  const base = keyedRecords(baseValue);
  const next = keyedRecords(nextValue);
  if (!current || !base || !next) return { value: clone(currentValue || []), conflicts: ["__invalid_ids"] };

  const merged = new Map(current);
  const conflicts = [];
  const localIds = new Set([...base.keys(), ...next.keys()]);
  for (const id of localIds) {
    const baseItem = base.get(id);
    const currentItem = current.get(id);
    const nextItem = next.get(id);
    if (same(nextItem, baseItem)) continue;

    if (same(currentItem, baseItem) || same(currentItem, nextItem)) {
      if (nextItem) merged.set(id, clone(nextItem));
      else merged.delete(id);
      continue;
    }

    if (baseItem && currentItem && nextItem) {
      const fields = changedFields(baseItem, nextItem);
      const lastWriteWinsFields = new Set([
        "ultimaAtualizacao",
        "updatedAt",
        "updatedBy",
        "editorSessionId",
      ]);
      const overlapping = fields.filter((field) => (
        !lastWriteWinsFields.has(field)
        && !same(currentItem[field], baseItem[field])
        && !same(currentItem[field], nextItem[field])
      ));
      if (overlapping.length > 0) {
        conflicts.push(...overlapping.map((field) => `${id}.${field}`));
      } else {
        merged.set(id, applyFields(currentItem, nextItem, fields));
      }
      continue;
    }

    conflicts.push(`${id}.__record`);
  }

  const order = [];
  for (const item of Array.isArray(currentValue) ? currentValue : []) {
    const id = String(item?.id || "").trim();
    if (merged.has(id) && !order.includes(id)) order.push(id);
  }
  for (const item of Array.isArray(nextValue) ? nextValue : []) {
    const id = String(item?.id || "").trim();
    if (merged.has(id) && !order.includes(id)) order.push(id);
  }
  for (const id of merged.keys()) if (!order.includes(id)) order.push(id);
  return { value: order.map((id) => clone(merged.get(id))), conflicts };
}

export function mergeSharedState(currentValue, baseValue, nextValue) {
  const current = sharedPart(currentValue);
  const base = sharedPart(baseValue);
  const next = sharedPart(nextValue);
  const merged = clone(current);
  const conflicts = [];
  for (const key of changedSharedKeys(base, next)) {
    if (same(current[key], base[key]) || same(current[key], next[key])) merged[key] = clone(next[key]);
    else if (key === "progressSnapshots") merged[key] = mergeSnapshots(current[key], next[key]);
    else if (["limpezas", "bloqueios", "desbloqueios", "contatos", "shutdownControl"].includes(key)) {
      const result = mergeKeyedCollection(current[key], base[key], next[key]);
      if (result.conflicts.length > 0) conflicts.push(...result.conflicts.map((field) => `${key}.${field}`));
      else merged[key] = result.value;
    }
    else conflicts.push(key);
  }
  merged.activities = [];
  return { merged, conflicts, changed: changedSharedKeys(current, merged) };
}

export function forecastShutdownActivities(activities, records, referenceTime) {
  const minute = 60_000;
  const activityById = new Map(activities.map((activity) => [activity.id, activity]));
  const readinessById = new Map(records.filter((item) => item.type === "readiness").map((item) => [item.activityId, item]));
  const cache = new Map();
  const visiting = new Set();

  function forecast(id) {
    if (cache.has(id)) return cache.get(id);
    const activity = activityById.get(id);
    if (!activity || visiting.has(id)) return null;
    const plannedStart = Date.parse(activity.inicio);
    const plannedFinish = Date.parse(activity.termino);
    if (!Number.isFinite(plannedStart) || !Number.isFinite(plannedFinish) || plannedFinish < plannedStart) return null;
    const status = String(activity.status || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const completed = status === "Concluida" || Number(activity.progresso) >= 100;
    const cancelled = status === "Cancelada";
    const actualStart = Date.parse(activity.inicioReal);
    if (completed || cancelled) {
      const actualFinish = Date.parse(activity.terminoReal);
      const result = { start: Number.isFinite(actualStart) ? actualStart : plannedStart,
        finish: Number.isFinite(actualFinish) ? actualFinish : plannedFinish,
        driverId: id, completed, cancelled, estimated: !Number.isFinite(actualFinish) };
      cache.set(id, result);
      return result;
    }
    const readiness = readinessById.get(id);
    const progress = Math.max(0, Math.min(100, Number(activity.progresso) || 0));
    const started = Number.isFinite(actualStart) || progress > 0;
    const duration = Number.isFinite(readiness?.remainingMinutes)
      ? Math.max(0, readiness.remainingMinutes) * minute
      : (plannedFinish - plannedStart) * (1 - progress / 100);
    const releaseTime = Date.parse(readiness?.readyAt);
    let start = started ? (Number.isFinite(actualStart) ? actualStart : plannedStart)
      : Math.max(referenceTime, plannedStart, Number.isFinite(releaseTime) ? releaseTime : plannedStart);
    let finish = Math.max(start, referenceTime) + duration;
    let driverId = id;
    visiting.add(id);
    for (const predecessor of activity.predecessoras || []) {
      const previous = forecast(predecessor.id);
      if (!previous) { visiting.delete(id); return null; }
      if (previous.cancelled) continue;
      const offset = Number(predecessor.lagMin || 0) * minute;
      const relation = predecessor.tipo || "TI";
      const fromStart = ["II", "SS", "IT", "SF"].includes(relation);
      const toFinish = ["TT", "FF", "IT", "SF"].includes(relation);
      const required = (fromStart ? previous.start : previous.finish) + offset;
      if (toFinish && required > finish) {
        finish = required;
        driverId = previous.driverId;
      } else if (!toFinish && !started && required > start) {
        start = required;
        if (required + duration > finish) driverId = previous.driverId;
        finish = Math.max(finish, required + duration);
      }
    }
    visiting.delete(id);
    const result = { start, finish, driverId, completed: false, cancelled: false, estimated: true };
    cache.set(id, result);
    return result;
  }

  for (const activity of activities) forecast(activity.id);
  return cache;
}
