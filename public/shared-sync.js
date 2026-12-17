import { initializeApp } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import {
  browserLocalPersistence,
  getAuth,
  onAuthStateChanged,
  setPersistence,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import {
  collection,
  deleteDoc,
  doc,
  getDocFromCache,
  getDocFromServer,
  getDocsFromCache,
  getDocsFromServer,
  initializeFirestore,
  limit,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  where,
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import {
  BUCKET_COUNT,
  collectActivityChanges,
  confirmActivityChanges,
  mergeSharedState,
  mergeProgressDocuments,
  bucketId,
  buildBuckets,
  clone,
  disciplineEmail,
  activityInShutdownWindow,
  canWriteShutdown,
  forecastShutdownActivities,
  progressMatchesShutdown,
  shutdownActivityIndex,
  shutdownIdOf,
  validateShutdownBackup,
  normalizeActivity,
  normalizeDiscipline,
  progressDisciplineId,
  progressGroupId,
  progressStorageIds,
  resolveActivityChange,
  same,
  sharedPart,
  splitActivityChanges,
  upsertProgressEntries,
} from "./firebase-sync-core.mjs?v=controle-parada-1";
import {
  ECONOMIC_FULL_REFRESH_MS,
  ECONOMIC_REFRESH_MS,
  billedQueryReads,
  shouldRunFullRefresh,
} from "./firebase-economic-policy.mjs?v=20260809-secure-login-3";

(function () {
  "use strict";

  const FIREBASE_CONFIG = {
    projectId: "pcm-gestaoparadas-kisley",
    appId: "1:80286517015:web:089f23c68d1e79c3a91952",
    databaseURL: "https://pcm-gestaoparadas-kisley-default-rtdb.firebaseio.com",
    storageBucket: "pcm-gestaoparadas-kisley.firebasestorage.app",
    apiKey: "AIzaSyAARULh-6IWVFwF5vGi8nBh1zNyGVYd6KY",
    authDomain: "pcm-gestaoparadas-kisley.firebaseapp.com",
    messagingSenderId: "80286517015",
  };
  const OPERATOR_EMAIL = "operador@ka-paradas.app";
  const SAVE_DELAY = 700;
  const FAST_SAVE_DELAY = 200;

  const app = initializeApp(FIREBASE_CONFIG);
  const auth = getAuth(app);
  const db = initializeFirestore(app, {
    experimentalAutoDetectLongPolling: true,
    ignoreUndefinedProperties: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
  // A base v2 começa vazia para a nova parada. As coleções antigas permanecem
  // intactas no Firestore como histórico e não são carregadas por esta versão.
  const stateRef = doc(db, "ka_free_state_v2", "current");
  const bucketsRef = collection(db, "ka_free_activity_buckets_v2");
  const legacyProgressRef = collection(db, "ka_discipline_progress_v2");
  const progressGroupsRef = collection(db, "ka_discipline_progress_groups_v3");
  const disciplineProgressRef = collection(db, "ka_discipline_progress_v4");
  const scopedProgressRef = collection(db, "ka_shutdown_progress_v5");
  const ECONOMIC_CACHE_KEY = "ka_economic_sync_v4";

  let operator = false;
  let disciplineEditor = false;
  let disciplineSession = null;
  let operatorName = "";
  let editorSessionId = "";
  let applyingRemote = false;
  let saving = false;
  let dirty = false;
  let pendingActivitySave = false;
  let saveTimer = null;
  let statusChip = null;
  let baselineActivities = new Map();
  let baselineSharedState = null;
  let stateLoaded = false;
  let bucketsLoaded = false;
  let progressLoaded = false;
  let remoteStateData = null;
  let remoteBuckets = new Map();
  let remoteProgress = new Map();
  let progressRevision = 0;
  let progressSchema = 0;
  let migratingProgress = false;
  let initializing = false;
  let pendingRemote = false;
  let lastRemoteSignature = "";
  let refreshTimer = null;
  let refreshing = false;
  let lastBucketTimestamp = null;
  let lastProgressTimestamp = null;
  let progressDocuments = new Map();
  let readBudget = { serverReads: 0, queries: 0, cacheLoads: 0, lastRefreshAt: 0 };
  let firstServerRefreshComplete = false;
  let hasServerState = false;
  let requireFreshState = false;

  function setInitialSyncPending(pending) {
    document.body?.classList.toggle("ka-sync-awaiting-online", Boolean(pending));
    document.documentElement.dataset.kaInitialOnlineSync = pending ? "pending" : "complete";
    window.kaInitialOnlineSyncComplete = !pending;
  }

  function ensureStatusUi() {
    const bar = document.getElementById("pcmAdminBar");
    if (bar && !document.getElementById("kaSharedStatus")) {
      statusChip = document.createElement("span");
      statusChip.id = "kaSharedStatus";
      statusChip.className = "ka-shared-status pending";
      statusChip.textContent = "Conectando à base gratuita...";
      const firstButton = bar.querySelector("button");
      bar.insertBefore(statusChip, firstButton);
    } else {
      statusChip = document.getElementById("kaSharedStatus");
    }

    if (bar && !document.getElementById("kaSharedRefresh")) {
      const refreshButton = document.createElement("button");
      refreshButton.id = "kaSharedRefresh";
      refreshButton.type = "button";
      refreshButton.className = "ka-shared-refresh";
      refreshButton.textContent = "Atualizar dados";
      refreshButton.title = "Buscar agora as alteracoes feitas em outros aparelhos";
      refreshButton.addEventListener("click", () => window.kaRefreshOnlineNow?.());
      const firstButton = bar.querySelector("button");
      bar.insertBefore(refreshButton, firstButton);
    }

    if (!document.getElementById("kaSharedSyncStyle")) {
      const style = document.createElement("style");
      style.id = "kaSharedSyncStyle";
      style.textContent = `
        .ka-shared-status {
          align-items:center;border:1px solid #dce7e1;border-radius:999px;display:inline-flex;
          font-size:10px;font-weight:850;gap:6px;letter-spacing:.01em;margin-right:2px;
          padding:6px 10px;text-transform:none;
        }
        .ka-shared-status::before {background:currentColor;border-radius:50%;content:"";height:6px;width:6px}
        .ka-shared-status.online {background:#e8f5ee;color:#007642;border-color:#c7e6d3}
        .ka-shared-status.pending {background:#fff6d6;color:#866500;border-color:#efdfb4}
        .ka-shared-status.error {background:#fbeeed;color:#a83426;border-color:#f1d3ce}
        .ka-shared-refresh {background:#fff;border:1px solid #cbd9d2;border-radius:999px;color:#176044;
          cursor:pointer;font-size:10px;font-weight:850;padding:6px 10px}
        .ka-shared-refresh:hover {background:#eef8f3}
        .ka-admin-login-overlay {align-items:center;background:rgba(7,25,18,.68);display:flex;inset:0;
          justify-content:center;padding:18px;position:fixed;z-index:2147483647}
        .ka-admin-login-dialog {background:#fff;border:1px solid #d9e6df;border-radius:18px;box-shadow:0 24px 70px rgba(0,0,0,.28);
          color:#183b2c;max-width:420px;padding:24px;width:100%}
        .ka-admin-login-dialog h2 {font-size:20px;margin:0 0 6px}
        .ka-admin-login-dialog p {color:#52675d;font-size:13px;line-height:1.45;margin:0 0 18px}
        .ka-admin-login-dialog label {display:block;font-size:12px;font-weight:850;margin:12px 0 5px}
        .ka-admin-login-dialog input {background:#fff;border:1px solid #baccc2;border-radius:10px;box-sizing:border-box;
          color:#173a2a;font-size:16px;padding:11px 12px;width:100%}
        .ka-admin-login-dialog input:focus {border-color:#00834b;box-shadow:0 0 0 3px rgba(0,131,75,.13);outline:0}
        .ka-admin-login-error {color:#ad2e24!important;font-weight:750;margin:9px 0 0!important;min-height:18px}
        .ka-admin-login-actions {display:flex;gap:10px;justify-content:flex-end;margin-top:16px}
        .ka-admin-login-actions button {border:0;border-radius:10px;cursor:pointer;font-weight:850;padding:10px 16px}
        .ka-admin-login-cancel {background:#edf2ef;color:#345246}
        .ka-admin-login-submit {background:#007c47;color:#fff}
        body:not(.admin-mode) input:not([type="search"]):not(#fEquipamento):not(#fBloqSearch),
        body:not(.admin-mode) textarea,
        body:not(.admin-mode) select:not(#fDisciplina):not(#fArea):not(#fStatus) {pointer-events:none}
        @media(max-width:720px){.admin-bar .admin-state{flex-basis:100%}.ka-shared-status{margin-right:auto}}
        @media print{.ka-shared-status,.ka-shared-refresh{display:none!important}}
      `;
      document.head.appendChild(style);
    }

    if (!document.getElementById("kaAdminLoginStyle")) {
      const loginStyle = document.createElement("style");
      loginStyle.id = "kaAdminLoginStyle";
      loginStyle.textContent = `
        .ka-admin-login-overlay {align-items:center!important;background:rgba(7,25,18,.68)!important;display:flex!important;
          inset:0!important;justify-content:center!important;margin:0!important;padding:18px!important;position:fixed!important;
          width:auto!important;height:auto!important;z-index:2147483647!important}
        .ka-admin-login-dialog {background:#fff!important;border:1px solid #d9e6df!important;border-radius:18px!important;
          box-shadow:0 24px 70px rgba(0,0,0,.28)!important;color:#183b2c!important;display:block!important;
          margin:0!important;max-width:420px!important;padding:24px!important;position:relative!important;width:100%!important}
        .ka-admin-login-dialog h2 {font-size:20px!important;margin:0 0 6px!important}
        .ka-admin-login-dialog p {color:#52675d!important;font-size:13px!important;line-height:1.45!important;margin:0 0 18px!important}
        .ka-admin-login-dialog label {display:block!important;font-size:12px!important;font-weight:850!important;margin:12px 0 5px!important}
        .ka-admin-login-dialog input {background:#fff!important;border:1px solid #baccc2!important;border-radius:10px!important;
          box-sizing:border-box!important;color:#173a2a!important;display:block!important;font-size:16px!important;
          padding:11px 12px!important;position:static!important;width:100%!important}
        .ka-admin-login-dialog input:focus {border-color:#00834b!important;box-shadow:0 0 0 3px rgba(0,131,75,.13)!important;outline:0!important}
        .ka-admin-login-error {color:#ad2e24!important;font-weight:750!important;margin:9px 0 0!important;min-height:18px!important}
        .ka-admin-login-actions {display:flex!important;gap:10px!important;justify-content:flex-end!important;margin-top:16px!important}
        .ka-admin-login-actions button {border:0!important;border-radius:10px!important;cursor:pointer!important;font-weight:850!important;padding:10px 16px!important}
        .ka-admin-login-cancel {background:#edf2ef!important;color:#345246!important}
        .ka-admin-login-submit {background:#007c47!important;color:#fff!important}
        @media(max-width:520px){.ka-admin-login-overlay{align-items:flex-start!important;padding-top:12vh!important}.ka-admin-login-dialog{max-width:calc(100vw - 28px)!important;padding:20px!important}}
        @media print{.ka-admin-login-overlay{display:none!important}}
      `;
      document.head.appendChild(loginStyle);
    }
  }

  function requestOperatorCredentials(initialName = "") {
    ensureStatusUi();
    return new Promise((resolve) => {
      document.getElementById("kaAdminLoginOverlay")?.remove();
      const overlay = document.createElement("div");
      overlay.id = "kaAdminLoginOverlay";
      overlay.className = "ka-admin-login-overlay";
      overlay.innerHTML = `
        <div class="ka-admin-login-dialog" role="dialog" aria-modal="true" aria-labelledby="kaAdminLoginTitle">
          <form id="kaAdminLoginForm" autocomplete="off">
            <h2 id="kaAdminLoginTitle">Acesso administrativo</h2>
            <p>Informe seu nome para o histórico e a senha de administrador.</p>
            <label for="kaAdminOperatorName">Seu nome</label>
            <input id="kaAdminOperatorName" type="text" maxlength="60" autocomplete="off" required>
            <label for="kaAdminOperatorPassword">Senha</label>
            <input id="kaAdminOperatorPassword" type="password" autocomplete="off" required>
            <p id="kaAdminLoginError" class="ka-admin-login-error" role="alert"></p>
            <div class="ka-admin-login-actions">
              <button class="ka-admin-login-cancel" type="button">Cancelar</button>
              <button class="ka-admin-login-submit" type="submit">Entrar</button>
            </div>
          </form>
        </div>`;
      document.body.appendChild(overlay);

      const form = overlay.querySelector("#kaAdminLoginForm");
      const nameInput = overlay.querySelector("#kaAdminOperatorName");
      const passwordInput = overlay.querySelector("#kaAdminOperatorPassword");
      const errorMessage = overlay.querySelector("#kaAdminLoginError");
      const cancelButton = overlay.querySelector(".ka-admin-login-cancel");
      const previousOverflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = "hidden";
      nameInput.value = String(initialName || "").slice(0, 60);
      passwordInput.name = `ka-admin-secret-${Date.now()}`;
      passwordInput.value = "";

      const finish = (credentials) => {
        document.removeEventListener("keydown", onKeyDown);
        document.documentElement.style.overflow = previousOverflow;
        overlay.remove();
        resolve(credentials);
      };
      const onKeyDown = (event) => {
        if (event.key === "Escape") finish(null);
      };
      document.addEventListener("keydown", onKeyDown);
      cancelButton.addEventListener("click", () => finish(null));
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) finish(null);
      });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const name = nameInput.value.trim();
        const password = passwordInput.value;
        if (!name) {
          errorMessage.textContent = "Informe seu nome para continuar.";
          nameInput.focus();
          return;
        }
        if (!password) {
          errorMessage.textContent = "Informe a senha de administrador.";
          passwordInput.focus();
          return;
        }
        finish({ name, password });
      });
      requestAnimationFrame(() => (nameInput.value ? passwordInput : nameInput).focus());
    });
  }

  function setStatus(message, tone) {
    ensureStatusUi();
    if (!statusChip) return;
    statusChip.textContent = message;
    statusChip.className = "ka-shared-status " + (tone || "pending");
  }

  function timeLabel(value) {
    const raw = value && typeof value.toDate === "function" ? value.toDate() : value;
    const date = raw ? new Date(raw) : new Date();
    if (Number.isNaN(date.getTime())) return "agora";
    return date.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  }

  function dateTimeLabel(value) {
    const raw = value && typeof value.toDate === "function" ? value.toDate() : value;
    const date = raw ? new Date(raw) : null;
    if (!date || Number.isNaN(date.getTime())) return "horário não disponível";
    return date.toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function createEditorSessionId() {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
    return `ka-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  function publishDisciplineSession() {
    window.kaDisciplineSession = disciplineSession ? { ...disciplineSession } : null;
    window.kaDisciplineEmail = disciplineEmail;
    if (typeof window.avRefreshAccess === "function") window.avRefreshAccess();
  }

  function savedEditorSessionId() {
    try { return sessionStorage.getItem("ka_editor_session") || ""; } catch { return ""; }
  }

  function renderEditorPresence() {
    if (operator) return;
    const button = document.getElementById("pcmAdminBtn");
    const updatedAt = remoteStateData?.updatedAt;
    setStatus(
      updatedAt ? `Online · consulta · ${timeLabel(updatedAt)}` : "Online · consulta pública",
      "online",
    );
    if (button) {
      button.dataset.editorBusy = "0";
      button.title = "Entrar com a conta compartilhada de edição";
    }
  }

  function buildState() {
    const state = typeof window.montarBancoSharePoint === "function"
      ? window.montarBancoSharePoint()
      : {
          schema: "ka_gestao_paradas_v2",
          activities: Array.isArray(window.activities) ? window.activities : [],
          bloqueios: Array.isArray(window.bloqueios) ? window.bloqueios : [],
          limpezas: Array.isArray(window.limpezas) ? window.limpezas : [],
          meetingPlan: Array.isArray(window.meetingPlan) ? window.meetingPlan : [],
          progressSnapshots: window.pcmProgressSnapshots || [],
          refTime: document.getElementById("refTime")?.value || "",
        };
    state.exportedAt = new Date().toISOString();
    state.shutdownControl = clone(window.kaShutdownControl || []);
    state.shutdownId = shutdownIdOf(remoteStateData);
    state.contatos = typeof window.pcmGetContatos === "function" ? window.pcmGetContatos() : [];
    return state;
  }

  function backupStateLocally(state) {
    try {
      localStorage.setItem("painel_parada_atividades", JSON.stringify(state.activities || []));
      localStorage.setItem("painel_parada_bloqueios", JSON.stringify(state.bloqueios || []));
      localStorage.setItem("painel_parada_limpezas", JSON.stringify(state.limpezas || []));
      localStorage.setItem("meetingPlan", JSON.stringify(state.meetingPlan || []));
      localStorage.setItem("pcmProgressSnapshots", JSON.stringify(state.progressSnapshots || []));
      localStorage.setItem("pcm_contatos_v1", JSON.stringify(state.contatos || []));
      if (typeof state.desbloqueioBaseName === "string") {
        localStorage.setItem("painel_parada_desbloqueios_nome", state.desbloqueioBaseName);
      }
      localStorage.setItem("painel_parada_refTime", state.refTime || "");
      localStorage.setItem("lastSaved", state.exportedAt || new Date().toISOString());
    } catch (error) {
      console.warn("Backup local da base compartilhada falhou", error);
    }
  }

  function applySharedFields(state) {
    window.kaShutdownControl = clone(state.shutdownControl || []);
    if (Array.isArray(state.bloqueios)) window.bloqueios = state.bloqueios.map((item) => ({ ...item }));
    if (Array.isArray(state.limpezas)) window.limpezas = state.limpezas.map((item) => ({ ...item }));
    if (Array.isArray(state.meetingPlan)) window.meetingPlan = clone(state.meetingPlan);
    if (Array.isArray(state.progressSnapshots)) window.pcmProgressSnapshots = clone(state.progressSnapshots);
    if (Array.isArray(state.desbloqueios) && typeof window.pcmSetDesbloqueios === "function") {
      window.pcmSetDesbloqueios(clone(state.desbloqueios), state.desbloqueioBaseName || "Base online compartilhada");
    }
    if (Array.isArray(state.contatos) && typeof window.pcmSetContatos === "function") {
      window.pcmSetContatos(clone(state.contatos));
    }
    const referenceTime = document.getElementById("refTime");
    if (referenceTime && typeof state.refTime === "string") referenceTime.value = state.refTime;
  }

  function refreshEmbeddedAndUi() {
    const state = buildState();
    const embedded = document.getElementById("dadosEmbutidos");
    if (embedded) embedded.textContent = JSON.stringify(state);
    backupStateLocally(state);
    const saveInfo = document.getElementById("saveInfo");
    if (saveInfo) saveInfo.textContent = `Base online sincronizada às ${timeLabel(state.exportedAt)}`;
    const saveToast = document.getElementById("saveToast");
    if (saveToast) saveToast.textContent = `☁ Firebase sincronizado: ${timeLabel(state.exportedAt)}`;
    if (typeof window.renderAll === "function") window.renderAll();
    if (typeof window.avRefreshAccess === "function") window.avRefreshAccess();
    if (typeof window.updateHeaderTimestamp === "function") window.updateHeaderTimestamp();
    window.dispatchEvent(new Event("ka:shutdown-state"));
  }

  function applyFullState(state, versions) {
    if (!state || !Array.isArray(state.activities)) return;
    applyingRemote = true;
    try {
      window.activities = state.activities.map(normalizeActivity);
      applySharedFields(state);
      baselineActivities = new Map();
      window.activities.forEach((activity) => {
        baselineActivities.set(activity.id, {
          activity: clone(activity),
          revision: Number(versions.get(activity.id) || 1),
        });
      });
      baselineSharedState = sharedPart(state);
      refreshEmbeddedAndUi();
    } finally {
      applyingRemote = false;
    }
  }

  function assembleRemoteState(includeOutsideWindow = false) {
    if (!remoteStateData) return null;
    const expected = Number(remoteStateData.bucketCount || BUCKET_COUNT);
    if (remoteBuckets.size < expected) return null;
    if (remoteStateData.resetting) return null;
    const shutdownId = shutdownIdOf(remoteStateData);
    const scope = remoteStateData.baseState?.shutdownControl?.find((record) => record.id === "shutdown-window");
    const entries = [];
    remoteBuckets.forEach((bucket) => {
      if (shutdownIdOf(bucket) !== shutdownId) return;
      (Array.isArray(bucket.entries) ? bucket.entries : []).forEach((entry) => entries.push(entry));
    });
    entries.sort((left, right) => Number(left.position || 0) - Number(right.position || 0));
    const versions = new Map();
    const selectedEntries = includeOutsideWindow ? entries : entries.filter((entry) => activityInShutdownWindow(entry.activity, scope));
    if (!includeOutsideWindow) window.kaShutdownExcludedCount = entries.length - selectedEntries.length;
    const activitiesFromBuckets = selectedEntries.map((entry) => {
      versions.set(entry.id, Number(entry.revision || 1));
      const activity = normalizeActivity(entry.activity);
      const progress = remoteProgress.get(String(activity.id));
      if (progressMatchesShutdown(activity, progress, shutdownId)) {
        activity.progresso = Math.max(0, Math.min(100, Number(progress.progresso || 0)));
        activity.status = String(progress.status || activity.status || "Não iniciada");
        activity.obs = String(progress.obs ?? activity.obs ?? "");
        if (typeof progress.inicioReal === "string" && progress.inicioReal) {
          activity.inicioReal = progress.inicioReal;
        }
        if (typeof progress.terminoReal === "string") {
          activity.terminoReal = progress.terminoReal;
        }
        activity.autoProgress = false;
        activity.updatedBy = String(progress.updatedBy || "");
        activity.updatedAt = progress.updatedAt?.toDate?.().toISOString() || progress.updatedAt || activity.updatedAt;
      }
      return activity;
    });
    const shared = sharedPart(remoteStateData.baseState);
    if (!shutdownId) {
      for (const key of ["bloqueios","limpezas","desbloqueios","desbloqueioBaseName"]) {
        if (!Object.hasOwn(remoteStateData.baseState || {}, key)) delete shared[key];
      }
    }
    return {
      state: { ...shared, activities: activitiesFromBuckets },
      versions,
      signature: JSON.stringify({
        stateRevision: remoteStateData.revision || 0,
        buckets: Array.from(remoteBuckets.entries()).map(([id, value]) => [id, value.revision || 0]),
        progressRevision,
      }),
    };
  }

  function applyAvailableRemote() {
    if (!stateLoaded || !bucketsLoaded || !progressLoaded) return;
    if (remoteStateData?.resetting) {
      setStatus("Limpeza em andamento. Aguarde a confirmação online.", "pending");
      return;
    }
    if (!remoteStateData) {
      if (operator && hasServerState && !initializing) initializeRemote();
      else if (!operator) setStatus("Online · aguardando a primeira carga do operador", "pending");
      return;
    }
    const assembled = assembleRemoteState();
    if (!assembled) {
      setStatus("Preparando a base compartilhada...", "pending");
      return;
    }
    if (saving || dirty) {
      pendingRemote = true;
      return;
    }
    if (!requireFreshState && typeof window.kaAvancoHasPendingEdits === "function" && window.kaAvancoHasPendingEdits()) {
      pendingRemote = true;
      const count = typeof window.kaAvancoPendingCount === "function" ? window.kaAvancoPendingCount() : 1;
      setStatus(`Atualização online aguardando você finalizar ${count} edição(ões)`, "pending");
      return;
    }
    if (assembled.signature !== lastRemoteSignature) {
      applyFullState(assembled.state, assembled.versions);
      requireFreshState = false;
      lastRemoteSignature = assembled.signature;
    }
    pendingRemote = false;
    const mode = operator
      ? `${operatorName} · administrador`
      : disciplineEditor
        ? `${disciplineSession?.name || "Disciplina"} · avanço`
        : "somente consulta";
    setStatus(`Online · ${mode} · ${timeLabel(remoteStateData.updatedAt)}`, "online");
  }

  async function initializeRemote() {
    if (initializing || !operator) return;
    initializing = true;
    setStatus("Criando a primeira base compartilhada...", "pending");
    try {
      await requireShutdownRules();
      const shutdownId = crypto.randomUUID();
      await runTransaction(db, async (transaction) => {
        const current = await transaction.get(stateRef);
        if (current.exists()) return;
        transaction.set(stateRef, {
          baseState: sharedPart({}),
          bucketCount: BUCKET_COUNT,
          progressSchema: 5,
          shutdownId,
          mutationId: crypto.randomUUID(),
          revision: 1,
          updatedAt: serverTimestamp(),
          updatedBy: operatorName,
          editorSessionId,
        });
        for (let index = 0; index < BUCKET_COUNT; index += 1) {
          const id = String(index).padStart(2, "0");
          transaction.set(doc(bucketsRef, id), {
            entries: [],
            activityIndex: {},
            shutdownId,
            revision: 1,
            updatedAt: serverTimestamp(),
            updatedBy: operatorName,
            editorSessionId,
          });
        }
      });
      setTimeout(() => refreshFromServer({ forceFull: true }), 500);
    } catch (error) {
      console.error("Initial Firebase load failed", error);
      setStatus("Não foi possível criar a base online", "error");
    } finally {
      initializing = false;
    }
  }

  async function clearSharedActivities() {
    if (!operator || !hasServerState) throw new Error("Entre como administrador e confirme a conexão.");
    if (saving || dirty || pendingActivitySave || refreshing) throw new Error("Aguarde a sincronização antes de limpar.");
    const expectedId = shutdownIdOf(remoteStateData);
    const shutdownId = remoteStateData?.resetting ? expectedId : crypto.randomUUID();
    saving = true;
    setStatus("Limpando a base operacional...", "pending");
    try {
      await requireShutdownRules();
      await runTransaction(db, async (transaction) => {
        const [state, ...buckets] = await Promise.all([transaction.get(stateRef), ...bucketRefs().map((ref) => transaction.get(ref))]);
        const online = state.data();
        if (shutdownIdOf(online) !== expectedId || !online) throw new Error("A parada ativa mudou. Atualize o painel.");
        if (online.resetting) return;
        transaction.set(stateRef, {
          ...editorMetadata(), shutdownId, resetting: true, mutationId: crypto.randomUUID(),
          baseState: sharedPart({}), bucketCount: BUCKET_COUNT, progressSchema: 5, revision: Number(online.revision || 0) + 1,
        });
        buckets.forEach((bucket) => transaction.set(bucket.ref, {
          ...editorMetadata(), shutdownId, entries: [], activityIndex: {}, revision: Number(bucket.data()?.revision || 0) + 1,
        }));
      });
      for (const collectionRef of [legacyProgressRef, progressGroupsRef, disciplineProgressRef, scopedProgressRef]) {
        await purgeProgressCollection(collectionRef, shutdownId);
      }
      await runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(stateRef);
        const data = snapshot.data();
        if (shutdownIdOf(data) !== shutdownId) throw new Error("A sessão de limpeza mudou.");
        if (data.resetting) transaction.set(stateRef, {
          ...data, ...editorMetadata(), resetting: false, mutationId: crypto.randomUUID(), revision: data.revision + 1,
        });
      });
    } finally {
      saving = false;
      await refreshFromServer({manual: true, forceFull: true});
    }
    if (shutdownIdOf(remoteStateData) !== shutdownId || remoteStateData.resetting) throw new Error("Confirmação da limpeza pendente.");
    return true;
  }

  async function requireShutdownRules() {
    await getDocsFromServer(query(scopedProgressRef, limit(1)));
  }

  function editorMetadata() {
    return {updatedAt: serverTimestamp(), updatedBy: operatorName || "Operador PCM", editorSessionId};
  }

  function bucketRefs() {
    return Array.from({ length: BUCKET_COUNT }, (_, index) => doc(bucketsRef, String(index).padStart(2, "0")));
  }

  async function purgeProgressCollection(collectionRef, shutdownId) {
    for (;;) {
      const page = await getDocsFromServer(query(collectionRef, limit(200)));
      if (page.empty) return;
      const deleted = await runTransaction(db, async (transaction) => {
        const state = (await transaction.get(stateRef)).data();
        if (!state?.resetting || shutdownIdOf(state) !== shutdownId) return false;
        page.forEach((item) => transaction.delete(item.ref));
        return true;
      });
      if (!deleted) return;
    }
  }

  async function restoreShutdownBackup(input) {
    if (!operator || !hasServerState || saving || dirty || pendingActivitySave) throw new Error("Aguarde a sincronização e entre como administrador.");
    const shutdownId = shutdownIdOf(remoteStateData);
    if (!shutdownId) throw new Error("A restauração exige uma nova base vazia.");
    const backup = validateShutdownBackup(input);
    const buckets = buildBuckets(backup.activities);
    saving = true;
    try {
      await runTransaction(db, async (transaction) => {
        const [state, ...snapshots] = await Promise.all([transaction.get(stateRef), ...bucketRefs().map((ref) => transaction.get(ref))]);
        const data = state.data();
        if (!canWriteShutdown(data, shutdownId) || snapshots.some((bucket) => bucket.data()?.entries?.length)
          || !same(sharedPart(data.baseState), sharedPart({}))) {
          throw new Error("Restaure apenas em uma base nova e vazia.");
        }
        transaction.set(stateRef, { ...data, ...editorMetadata(), baseState: sharedPart(backup),
          mutationId: crypto.randomUUID(), revision: data.revision + 1 });
        snapshots.forEach((bucket) => {
          const entries = buckets.get(bucket.id) || [];
          transaction.set(bucket.ref, {
            ...editorMetadata(), shutdownId, entries, activityIndex: shutdownActivityIndex(entries),
            revision: Number(bucket.data()?.revision || 0) + 1,
          });
        });
      });
    } finally {
      saving = false;
    }
    return refreshFromServer({manual: true, forceFull: true});
  }

  async function saveActivityChanges(changes, shutdownId) {
    if (changes.length === 0) return { conflicts: [] };
    const grouped = new Map();
    changes.forEach((change) => {
      const id = bucketId(change.id);
      if (!grouped.has(id)) grouped.set(id, []);
      grouped.get(id).push(change);
    });
    const ids = Array.from(grouped.keys());
    const result = await runTransaction(db, async (transaction) => {
      const [state, ...snapshots] = await Promise.all([transaction.get(stateRef), ...ids.map((id) => transaction.get(doc(bucketsRef, id)))]);
      if (!canWriteShutdown(state.data(), shutdownId)) throw new Error("A parada ativa mudou. Atualize o painel.");
      const conflicts = [];
      ids.forEach((id, bucketIndex) => {
        const snapshot = snapshots[bucketIndex];
        const data = snapshot.exists() ? snapshot.data() : { entries: [], revision: 0 };
        const entries = Array.isArray(data.entries) ? clone(data.entries) : [];
        let changed = false;
        grouped.get(id).forEach((change) => {
          const index = entries.findIndex((entry) => entry.id === change.id);
          const currentEntry = index >= 0 ? entries[index] : null;
          // A second write from this same tab may arrive before the realtime
          // listener refreshes the local baseline. In that case, the newest
          // change from the same session wins. Other sessions still use the
          // field-level merge and retain genuine conflict protection.
          const sameEditorSession = Boolean(
            editorSessionId && data.editorSessionId === editorSessionId,
          );
          const result = resolveActivityChange(currentEntry, change, sameEditorSession);
          if (!result.accepted) {
            conflicts.push({ id: change.id, fields: result.fields || [], current: result.current || currentEntry });
            return;
          }
          if (result.deleted) {
            if (index >= 0) {
              entries.splice(index, 1);
              changed = true;
            }
          } else if (index >= 0) {
            entries[index] = result.entry;
            changed = true;
          } else {
            entries.push(result.entry);
            changed = true;
          }
        });
        if (changed) {
          transaction.set(doc(bucketsRef, id), {
            entries,
            ...(shutdownId ? { shutdownId, activityIndex: shutdownActivityIndex(entries) } : {}),
            revision: Number(data.revision || 0) + 1,
            updatedAt: serverTimestamp(),
            updatedBy: operatorName,
            editorSessionId,
          });
        }
      });
      return { conflicts };
    });
    // O documento de progresso e secundario. A atividade ja foi removida do
    // bloco principal; se a limpeza deste historico falhar, isso nao pode
    // restaurar nem bloquear a exclusao confirmada pelo administrador.
    const deletedChanges = changes.filter((change) => change.deleted);
    if (deletedChanges.length > 0) {
      await Promise.allSettled(deletedChanges.map(async (change) => {
        if (shutdownId) {
          const ref = doc(scopedProgressRef, change.id);
          await runTransaction(db, async (transaction) => {
            const [state, progress] = await Promise.all([transaction.get(stateRef), transaction.get(ref)]);
            if (canWriteShutdown(state.data(), shutdownId) && shutdownIdOf(progress.data()) === shutdownId) transaction.delete(ref);
          });
          return;
        }
        await deleteDoc(doc(legacyProgressRef, encodeURIComponent(String(change.id))));
        if (progressSchema < 3) return;
        const discipline = change.base?.disciplina || "";
        const key = normalizeDiscipline(discipline);
        const documentIds = progressSchema >= 4
          ? new Set([progressDisciplineId(key), ...progressStorageIds(key, change.id),
            ...Array.from(progressDocuments).filter(([, value]) =>
              value.entries?.some((entry) => String(entry.activityId) === String(change.id))).map(([id]) => id)])
          : new Set([progressGroupId(key, change.id)]);
        for (const documentId of documentIds) {
          const groupedDoc = doc(progressSchema >= 4 ? disciplineProgressRef : progressGroupsRef, documentId);
          await runTransaction(db, async (transaction) => {
            const snapshot = await transaction.get(groupedDoc);
            if (!snapshot.exists()) return;
            const current = snapshot.data();
            const entries = (Array.isArray(current.entries) ? current.entries : [])
              .filter((entry) => String(entry?.activityId) !== String(change.id));
            transaction.set(groupedDoc, {
              ...current,
              entries,
              updatedAt: serverTimestamp(),
              updatedBy: operatorName,
              editorSessionId,
            });
          });
        }
      }));
    }
    return result;
  }

  async function saveSharedChanges(currentShared, expectedShutdown) {
    if (baselineSharedState && same(baselineSharedState, currentShared)) return { conflicts: [] };
    return runTransaction(db, async (transaction) => {
      const snapshot = await transaction.get(stateRef);
      if (!snapshot.exists()) throw new Error("A base online ainda não foi criada");
      const data = snapshot.data();
      if (!canWriteShutdown(data, expectedShutdown)) throw new Error("A parada ativa mudou. Atualize o painel.");
      const onlineShared = sharedPart(data.baseState);
      const sameEditorSession = Boolean(
        editorSessionId && data.editorSessionId === editorSessionId,
      );
      const merged = sameEditorSession
        ? { merged: currentShared, conflicts: [] }
        : mergeSharedState(
            onlineShared,
            baselineSharedState || onlineShared,
            currentShared,
          );
      if (merged.conflicts.length > 0) return { conflicts: merged.conflicts };
      if (!expectedShutdown) {
        for (const key of ["bloqueios","limpezas","desbloqueios","desbloqueioBaseName"]) {
          if (!Object.hasOwn(data.baseState || {}, key)) delete merged.merged[key];
        }
      }
      transaction.set(stateRef, {
        ...data,
        baseState: merged.merged,
        ...(expectedShutdown ? { mutationId: crypto.randomUUID() } : {}),
        bucketCount: BUCKET_COUNT,
        revision: Number(data.revision || 0) + 1,
        updatedAt: serverTimestamp(),
        updatedBy: operatorName,
        editorSessionId,
      });
      return { conflicts: merged.conflicts };
    });
  }

  async function saveRemote() {
    if (!operator || applyingRemote || !hasServerState || requireFreshState || remoteStateData?.resetting) return;
    if (saving) {
      dirty = true;
      return;
    }
    saving = true;
    dirty = false;
    const shutdownId = shutdownIdOf(remoteStateData);
    const shouldSaveActivities = pendingActivitySave;
    pendingActivitySave = false;
    setStatus("Sincronizando alterações...", "pending");
    let saveFailed = false;
    let saveConflicted = false;
    try {
      const changes = shouldSaveActivities
        ? collectActivityChanges(window.activities, baselineActivities)
        : [];
      const separatedChanges = splitActivityChanges(changes);
      const currentShared = sharedPart(buildState());
      if (!shutdownId) {
        for (const key of ["bloqueios","limpezas","desbloqueios","desbloqueioBaseName"]) {
          if (!Object.hasOwn(remoteStateData?.baseState || {}, key)) currentShared[key] = baselineSharedState?.[key] ?? sharedPart({})[key];
        }
      }
      const hadSharedChanges = !baselineSharedState || !same(baselineSharedState, currentShared);
      const hadChanges = separatedChanges.structural.length > 0
        || separatedChanges.progress.length > 0
        || hadSharedChanges;
      const activityResult = shouldSaveActivities
        ? await saveActivityChanges(separatedChanges.structural, shutdownId)
        : { conflicts: [] };
      if (shouldSaveActivities && activityResult.conflicts.length === 0) {
        baselineActivities = confirmActivityChanges(baselineActivities, separatedChanges.structural);
        for (const progressChange of separatedChanges.progress) {
          await saveDisciplineProgress(progressChange.id, progressChange.patch, shutdownId);
        }
        // Confirme a imagem completa exibida no navegador. Isso impede que o
        // mesmo avanco, ja salvo na colecao da disciplina, volte a ser tratado
        // como uma alteracao estrutural pendente na proxima gravacao.
        changes.forEach((change) => {
          if (change.deleted) {
            baselineActivities.delete(String(change.id));
            return;
          }
          const activity = (Array.isArray(window.activities) ? window.activities : [])
            .find((item) => String(item.id) === String(change.id));
          if (!activity) return;
          const previous = baselineActivities.get(String(change.id));
          baselineActivities.set(String(change.id), {
            activity: clone(activity),
            revision: Number(previous?.revision || 1),
          });
        });
      }
      const sharedResult = await saveSharedChanges(currentShared, shutdownId);
      const conflicts = [...activityResult.conflicts, ...sharedResult.conflicts];
      if (conflicts.length > 0) {
        saveConflicted = true;
        setStatus("Online · conflito identificado; a versão mais recente foi preservada", "error");
        if (typeof window.showSaveToast === "function") {
          window.showSaveToast("⚠ Outra pessoa alterou o mesmo item. A versão online mais recente foi preservada.");
        }
      } else {
        baselineSharedState = clone(currentShared);
        setStatus(`Online · ${operatorName} · salvo às ${timeLabel()}`, "online");
        const saveInfo = document.getElementById("saveInfo");
        if (saveInfo) saveInfo.textContent = `Base online atualizada às ${timeLabel()}`;
        if (hadChanges && typeof window.showSaveToast === "function") window.showSaveToast("✓ Alteração publicada para todos");
      }
    } catch (error) {
      saveFailed = true;
      console.error("Shared state save failed", error);
      dirty = false;
      const denied = error?.code === "permission-denied";
      if (denied) {
        setStatus("Firebase recusou a gravação · confira as regras publicadas", "error");
      } else {
        setStatus("Falha ao sincronizar · sua sessão continua ativa", "error");
      }
    } finally {
      saving = false;
      if (!dirty && pendingRemote) applyAvailableRemote();
      if (dirty && !saveFailed) scheduleSave(120);
    }
    return !saveFailed && !saveConflicted;
  }

  function scheduleSave(delay, includeActivities) {
    if (!operator || applyingRemote || !hasServerState || requireFreshState || remoteStateData?.resetting) return;
    if (includeActivities === true) pendingActivitySave = true;
    dirty = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveRemote();
    }, typeof delay === "number" ? delay : SAVE_DELAY);
  }

  async function flushSharedChanges() {
    if (!operator || !hasServerState || requireFreshState || remoteStateData?.resetting) throw new Error("Aguarde o carregamento da base online.");
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    const deadline = Date.now() + 10000;
    while (saving && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (saving) throw new Error("A sincronização anterior ainda não terminou");
    dirty = true;
    const saved = await saveRemote();
    if (!saved || dirty) throw new Error("A alteração não foi confirmada pelo Firebase. Sua sessão continua ativa; verifique as regras e a conexão.");
    return true;
  }

  async function saveDisciplineProgress(activityId, patch, shutdownId = shutdownIdOf(remoteStateData)) {
    const activity = (Array.isArray(window.activities) ? window.activities : [])
      .find((item) => String(item.id) === String(activityId));
    if (!activity) throw new Error("Atividade não encontrada na base online");
    if (!hasServerState || requireFreshState || remoteStateData?.resetting || shutdownId !== shutdownIdOf(remoteStateData)) throw new Error("Aguarde o carregamento da parada ativa.");
    const expectedKey = normalizeDiscipline(activity.disciplina);
    const expectedEmail = disciplineEmail(activity.disciplina);
    if (!operator) {
      if (!disciplineEditor || !disciplineSession) throw new Error("Entre com a senha da sua disciplina");
      if (disciplineSession.key !== expectedKey || disciplineSession.email !== expectedEmail) {
        throw new Error("Esta atividade pertence a outra disciplina");
      }
    }
    const numericProgress = Number(patch?.progresso || 0);
    if (!Number.isFinite(numericProgress)) throw new Error("Informe um avanço numérico.");
    const progress = Math.max(0, Math.min(100, numericProgress));
    const status = String(patch?.status || "Não iniciada");
    const observation = String(patch?.obs || "").slice(0, 4000);
    const updater = String(patch?.updatedBy || disciplineSession?.name || operatorName || "Editor").slice(0, 80);
    const needsActualStart = progress > 0 || status === "Em andamento" || status === "Conclu\u00edda";
    const actualStart = needsActualStart
      ? String(patch?.inicioReal || activity.inicioReal || activity.inicio || "").slice(0, 40)
      : String(patch?.inicioReal || activity.inicioReal || "").slice(0, 40);
    const completed = progress >= 100 || status === "Conclu\u00edda";
    const actualFinish = completed
      ? String(patch?.terminoReal || activity.terminoReal || activity.termino || "").slice(0, 40) : "";
    if (actualStart && actualFinish && new Date(actualFinish).getTime() < new Date(actualStart).getTime()) {
      throw new Error("O t\u00e9rmino real n\u00e3o pode ser anterior ao in\u00edcio real");
    }
    const useGroupedProgress = progressSchema >= 3;
    const storageIds = progressStorageIds(expectedKey, activity.id);
    const progressDoc = progressSchema >= 4
      ? doc(disciplineProgressRef, storageIds[0])
      : useGroupedProgress
        ? doc(progressGroupsRef, progressGroupId(expectedKey, activity.id))
        : doc(legacyProgressRef, encodeURIComponent(String(activity.id)));
    const progressValue = {
      activityId: String(activity.id),
      disciplineKey: expectedKey,
      disciplineName: String(activity.disciplina || ""),
      editorEmail: expectedEmail,
      progresso: progress,
      status,
      obs: observation,
      updatedBy: updater,
      inicioReal: actualStart,
      editorSessionId: editorSessionId || createEditorSessionId(),
      terminoReal: actualFinish,
      updatedAt: new Date().toISOString(),
    };
    setStatus(`Salvando avanço de ${activity.disciplina}...`, "pending");
    try {
      await runTransaction(db, async (transaction) => {
        const online = await transaction.get(stateRef);
        if (!canWriteShutdown(online.data(), shutdownId)) throw new Error("A parada ativa mudou. Atualize o painel.");
        if (shutdownId) {
          transaction.set(doc(scopedProgressRef, activity.id), {
            ...progressValue, shutdownId, bucketId: bucketId(activity.id), editorUid: auth.currentUser.uid, updatedAt: serverTimestamp(),
          });
        } else if (useGroupedProgress) {
          const dedicatedDoc = progressSchema >= 4 ? doc(disciplineProgressRef, storageIds[1]) : null;
          const [snapshot, dedicatedSnapshot] = await Promise.all([
            transaction.get(progressDoc),
            dedicatedDoc ? transaction.get(dedicatedDoc) : Promise.resolve(null),
          ]);
          const current = snapshot.exists() ? snapshot.data() : {};
          let targetDoc = progressDoc;
          let entries = upsertProgressEntries(current.entries, progressValue);
          if (dedicatedDoc && (dedicatedSnapshot.exists() || !entries)) {
            targetDoc = dedicatedDoc;
            entries = upsertProgressEntries(dedicatedSnapshot.exists() ? dedicatedSnapshot.data().entries : [], progressValue);
          }
          if (!entries) throw new Error("O bloco de avanços está cheio; os dados atuais foram preservados.");
          transaction.set(targetDoc, {
            disciplineKey: expectedKey,
            disciplineName: String(activity.disciplina || ""),
            editorEmail: expectedEmail,
            entries,
            updatedBy: updater,
            editorSessionId: progressValue.editorSessionId,
            updatedAt: serverTimestamp(),
          });
        } else {
          transaction.set(progressDoc, { ...progressValue, updatedAt: serverTimestamp() });
        }
      });
      remoteProgress.set(String(activity.id), { ...progressValue, ...(shutdownId ? { shutdownId } : {}) });
      progressRevision += 1;
      lastRemoteSignature = "";
      activity.progresso = progress;
      activity.status = status;
      activity.obs = observation;
      activity.autoProgress = false;
      activity.inicioReal = actualStart;
      activity.updatedBy = updater;
      setStatus(`Online · ${updater} · avanço salvo às ${timeLabel()}`, "online");
      activity.terminoReal = actualFinish;
      return true;
    } catch (error) {
      console.error("Discipline progress save failed", error);
      setStatus(
        error?.code === "permission-denied"
          ? "Firebase recusou o avanço · publique as regras atualizadas"
          : "Falha ao salvar avanço · sessão mantida",
        "error",
      );
      throw new Error("O avanço não foi confirmado online. A sessão continua aberta; confira a conexão e as regras do Firebase.");
    }
  }

  function wrapSaver(name, delay) {
    const original = window[name];
    if (typeof original !== "function" || original.__kaSharedWrapped) return;
    const wrapped = function () {
      const result = original.apply(this, arguments);
      if (result && typeof result.then === "function") {
        result.then(() => { if (!applyingRemote) scheduleSave(delay, name === "saveLocal"); });
      } else if (!applyingRemote) scheduleSave(delay, name === "saveLocal");
      return result;
    };
    wrapped.__kaSharedWrapped = true;
    window[name] = wrapped;
  }

  function installSaveHooks() {
    [
      "saveLocal",
      "saveMeetingPlan",
      "saveBloqueiosLocal",
      "quickDesbloqueioStatus",
      "quickDesbloqueioImpacto",
    ].forEach((name) => wrapSaver(name));
    [
      "saveLimpezasLocal",
      "saveLimpeza",
      "deleteLimpeza",
      "quickLimpezaStatus",
      "quickLimpezaProgress",
    ].forEach((name) => wrapSaver(name, FAST_SAVE_DELAY));
  }

  async function login() {
    let rememberedName = "";
    try { rememberedName = localStorage.getItem("ka_operator_name") || ""; } catch {}
    const credentials = await requestOperatorCredentials(rememberedName);
    if (!credentials) return;
    const { name, password } = credentials;
    setStatus("Validando acesso de edição...", "pending");
    try {
      await setPersistence(auth, browserLocalPersistence);
      await signInWithEmailAndPassword(auth, OPERATOR_EMAIL, password);
      const cleanName = name.trim().slice(0, 60);
      editorSessionId = createEditorSessionId();
      sessionStorage.setItem("ka_editor_session", editorSessionId);
      localStorage.setItem("ka_operator_name", cleanName);
      sessionStorage.setItem("pcm_admin", "1");
      window.alert(`Acesso liberado para ${cleanName}. Vários computadores podem editar atividades diferentes ao mesmo tempo.`);
      window.location.reload();
    } catch (error) {
      console.error("Operator login failed", error);
      try { await signOut(auth); } catch {}
      try {
        sessionStorage.removeItem("ka_editor_session");
        sessionStorage.setItem("pcm_admin", "0");
      } catch {}
      setStatus("Senha incorreta ou acesso indisponível", "error");
      window.alert("Senha incorreta. Verifique e tente novamente.");
    }
  }

  async function loginDiscipline(discipline, password, name) {
    const cleanDiscipline = String(discipline || "").trim();
    const email = disciplineEmail(cleanDiscipline);
    const cleanName = String(name || "").trim().slice(0, 80);
    if (!email) throw new Error("Selecione uma disciplina");
    if (!cleanName) throw new Error("Informe seu nome");
    const passwordless = window.kaPasswordlessFieldAccess;
    if (!passwordless && !password) throw new Error("Informe a senha da disciplina");
    setStatus(`Validando acesso de ${cleanDiscipline}...`, "pending");
    try {
      await setPersistence(auth, browserLocalPersistence);
      if (passwordless) {
        if (!auth.currentUser?.isAnonymous) await signInAnonymously(auth);
      } else {
        const credential = await signInWithEmailAndPassword(auth, email, password);
        if (credential.user.email !== email) throw new Error("Conta incompatível com a disciplina");
      }
      editorSessionId = createEditorSessionId();
      disciplineSession = {
        discipline: cleanDiscipline,
        key: normalizeDiscipline(cleanDiscipline),
        email,
        name: cleanName,
        anonymous: passwordless,
      };
      disciplineEditor = true;
      operator = false;
      try {
        sessionStorage.setItem("ka_editor_session", editorSessionId);
        localStorage.setItem("ka_discipline_session", JSON.stringify(disciplineSession));
        sessionStorage.setItem("pcm_admin", "0");
        localStorage.setItem("ka_discipline_name", cleanName);
      } catch {}
      publishDisciplineSession();
      setStatus(`Online · ${cleanName} · ${cleanDiscipline}`, "online");
      return { ...disciplineSession };
    } catch (error) {
      console.error("Discipline login failed", error);
      if (passwordless) throw new Error("O acesso sem senha não está disponível. Confira a conexão e a configuração de acesso do Firebase.");
      setStatus("Senha incorreta ou conta da disciplina não cadastrada", "error");
      throw new Error(`Não foi possível entrar em ${cleanDiscipline}. Confira a senha e o cadastro ${email} no Firebase.`);
    }
  }

  async function logout() {
    try {
      await signOut(auth);
    } finally {
      editorSessionId = "";
      try {
        sessionStorage.removeItem("ka_editor_session");
        localStorage.removeItem("ka_discipline_session");
        sessionStorage.setItem("pcm_admin", "0");
      } catch {}
      window.location.reload();
    }
  }

  function waitForAuth() {
    return new Promise((resolve) => {
      let unsubscribe = () => {};
      unsubscribe = onAuthStateChanged(auth, (user) => {
        unsubscribe();
        resolve(user);
      }, () => resolve(null));
    });
  }

  function timestampAfter(left, right) {
    if (!left) return false;
    if (!right) return true;
    if (Number(left.seconds || 0) !== Number(right.seconds || 0)) {
      return Number(left.seconds || 0) > Number(right.seconds || 0);
    }
    return Number(left.nanoseconds || 0) > Number(right.nanoseconds || 0);
  }

  function newestTimestamp(current, value) {
    return timestampAfter(value, current) ? value : current;
  }

  function progressReference(schema) {
    if (schema >= 5) return scopedProgressRef;
    if (schema >= 4) return disciplineProgressRef;
    if (schema >= 3) return progressGroupsRef;
    return legacyProgressRef;
  }

  function mergeProgressSnapshot(snapshot, schema, replace) {
    if (replace) {
      remoteProgress = new Map();
      progressDocuments = new Map();
    }
    snapshot.forEach((item) => {
      progressDocuments.set(item.id, item.data());
      lastProgressTimestamp = newestTimestamp(lastProgressTimestamp, item.data()?.updatedAt);
    });
    remoteProgress = mergeProgressDocuments(progressDocuments, schema);
    progressRevision += 1;
  }

  function mergeBucketSnapshot(snapshot, replace) {
    if (replace) remoteBuckets = new Map();
    snapshot.forEach((item) => {
      remoteBuckets.set(item.id, item.data());
      lastBucketTimestamp = newestTimestamp(lastBucketTimestamp, item.data()?.updatedAt);
    });
  }

  function progressValues(snapshot, schema) {
    const values = [];
    snapshot.forEach((item) => {
      if (schema >= 3) values.push(...(Array.isArray(item.data()?.entries) ? item.data().entries : []));
      else values.push(item.data());
    });
    return values.filter((value) => value?.activityId && value?.disciplineKey);
  }

  async function migrateProgressToV4(snapshot, sourceSchema) {
    if (!operator || migratingProgress || Number(remoteStateData?.progressSchema || 2) >= 4) return;
    migratingProgress = true;
    setStatus("Otimizando os avancos para reduzir leituras...", "pending");
    try {
      const grouped = new Map();
      progressValues(snapshot, sourceSchema).forEach((value) => {
        if (!value?.activityId || !value?.disciplineKey) return;
        const id = progressDisciplineId(value.disciplineKey);
        if (!grouped.has(id)) grouped.set(id, []);
        grouped.get(id).push(value);
      });
      await runTransaction(db, async (transaction) => {
        const stateSnapshot = await transaction.get(stateRef);
        if (!stateSnapshot.exists()) throw new Error("A base online ainda nao foi criada");
        const stateData = stateSnapshot.data();
        if (Number(stateData.progressSchema || 2) >= 4) return;
        const groupIds = Array.from(grouped.keys());
        const groupSnapshots = await Promise.all(groupIds.map((id) => transaction.get(doc(disciplineProgressRef, id))));
        groupIds.forEach((id, index) => {
          const current = groupSnapshots[index].exists() ? groupSnapshots[index].data() : {};
          const entries = new Map((Array.isArray(current.entries) ? current.entries : [])
            .filter((entry) => entry?.activityId)
            .map((entry) => [String(entry.activityId), entry]));
          grouped.get(id).forEach((entry) => entries.set(String(entry.activityId), entry));
          const first = grouped.get(id)[0] || {};
          transaction.set(doc(disciplineProgressRef, id), {
            disciplineKey: String(first.disciplineKey || current.disciplineKey || ""),
            disciplineName: String(first.disciplineName || current.disciplineName || ""),
            editorEmail: String(first.editorEmail || current.editorEmail || ""),
            entries: Array.from(entries.values()),
            updatedAt: serverTimestamp(),
            updatedBy: operatorName || "Migracao automatica",
            editorSessionId,
          });
        });
        transaction.set(stateRef, {
          ...stateData,
          progressSchema: 4,
          revision: Number(stateData.revision || 0) + 1,
          updatedAt: serverTimestamp(),
          updatedBy: operatorName || "Migracao automatica",
          editorSessionId,
        });
      });
      setStatus("Avancos consolidados - modo economico ativado", "online");
      setTimeout(() => refreshFromServer({ forceFull: true }), 500);
    } catch (error) {
      console.error("Progress migration failed", error);
      setStatus("Modo economico aguardando nova tentativa - dados atuais preservados", "error");
      setTimeout(() => {
        if (operator && Number(remoteStateData?.progressSchema || 2) < 4) {
          migrateProgressToV4(snapshot, sourceSchema);
        }
      }, 30000);
    } finally {
      migratingProgress = false;
    }
  }

  function cacheMetadata() {
    try { return JSON.parse(localStorage.getItem(ECONOMIC_CACHE_KEY) || "null") || {}; } catch { return {}; }
  }

  function saveCacheMetadata(fullRefresh) {
    try {
      const previous = cacheMetadata();
      localStorage.setItem(ECONOMIC_CACHE_KEY, JSON.stringify({
        fullCompletedAt: fullRefresh ? Date.now() : Number(previous.fullCompletedAt || 0),
        bucketUpdatedAtMs: lastBucketTimestamp?.toMillis?.() || 0,
        progressUpdatedAtMs: lastProgressTimestamp?.toMillis?.() || 0,
        progressSchema,
      }));
    } catch {}
  }

  function recordDocumentRead() {
    readBudget.serverReads += 1;
    readBudget.queries += 1;
  }

  function recordQueryReads(snapshot) {
    readBudget.serverReads += billedQueryReads(snapshot?.size || 0);
    readBudget.queries += 1;
  }

  function publishReadBudget() {
    readBudget.lastRefreshAt = Date.now();
    window.kaFirebaseReadBudget = { ...readBudget };
  }

  async function loadCachedData() {
    try {
      const stateSnapshot = await getDocFromCache(stateRef);
      remoteStateData = stateSnapshot.exists() ? stateSnapshot.data() : null;
      stateLoaded = true;
    } catch {
      stateLoaded = true;
    }
    progressSchema = Number(remoteStateData?.progressSchema || 4);
    try {
      const [bucketSnapshot, progressSnapshot] = await Promise.all([
        getDocsFromCache(bucketsRef),
        getDocsFromCache(progressReference(progressSchema)),
      ]);
      mergeBucketSnapshot(bucketSnapshot, true);
      mergeProgressSnapshot(progressSnapshot, progressSchema, true);
      readBudget.cacheLoads += bucketSnapshot.size + progressSnapshot.size + (remoteStateData ? 1 : 0);
    } catch (error) {
      console.warn("Cache local ainda nao esta disponivel", error);
    }
    bucketsLoaded = true;
    progressLoaded = true;
    if (firstServerRefreshComplete) applyAvailableRemote();
  }

  function incrementalReference(reference, timestamp) {
    return timestamp ? query(reference, where("updatedAt", ">", timestamp)) : reference;
  }

  async function refreshFromServer(options = {}) {
    if (refreshing || (document.visibilityState === "hidden" && !options.manual)) return false;
    refreshing = true;
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    if (options.manual || !firstServerRefreshComplete) {
      setStatus("Atualizando os dados online...", "pending");
    }
    try {
      const previousSchema = progressSchema;
      const previousId = shutdownIdOf(remoteStateData);
      const stateSnapshot = await getDocFromServer(stateRef);
      recordDocumentRead();
      remoteStateData = stateSnapshot.exists() ? stateSnapshot.data() : null;
      stateLoaded = true;
      progressSchema = Number(remoteStateData?.progressSchema || 4);
      const generationChanged = previousId !== shutdownIdOf(remoteStateData);
      if (generationChanged || remoteStateData?.resetting) {
        if (disciplineSession && !disciplineSession.anonymous) {
          disciplineEditor = false;
          disciplineSession = null;
          try { localStorage.removeItem("ka_discipline_session"); } catch {}
          publishDisciplineSession();
        }
        if (saveTimer) clearTimeout(saveTimer);
        saveTimer = null;
        dirty = false;
        pendingActivitySave = false;
        requireFreshState = true;
        lastBucketTimestamp = null;
        lastProgressTimestamp = null;
      }
      window.kaPasswordlessFieldAccess = Boolean(shutdownIdOf(remoteStateData) && !remoteStateData?.resetting);

      const metadata = cacheMetadata();
      if (!lastBucketTimestamp && metadata.bucketUpdatedAtMs) {
        lastBucketTimestamp = Timestamp.fromMillis(Math.max(0, Number(metadata.bucketUpdatedAtMs) - 1));
      }
      if (!lastProgressTimestamp && metadata.progressUpdatedAtMs && previousSchema === progressSchema) {
        lastProgressTimestamp = Timestamp.fromMillis(Math.max(0, Number(metadata.progressUpdatedAtMs) - 1));
      }
      const expectedBuckets = Number(remoteStateData?.bucketCount || BUCKET_COUNT);
      const forceFull = generationChanged || requireFreshState || Boolean(options.forceFull)
        || shouldRunFullRefresh(metadata.fullCompletedAt)
        || remoteBuckets.size < expectedBuckets;
      const fullProgress = forceFull || previousSchema !== progressSchema || !lastProgressTimestamp
        || (operator && progressSchema < 4);
      const bucketRequest = forceFull
        ? bucketsRef
        : incrementalReference(bucketsRef, lastBucketTimestamp);
      const progressRef = progressReference(progressSchema);
      const progressRequest = fullProgress
        ? progressRef
        : incrementalReference(progressRef, lastProgressTimestamp);
      const [bucketSnapshot, progressSnapshot] = await Promise.all([
        getDocsFromServer(bucketRequest),
        getDocsFromServer(progressRequest),
      ]);
      recordQueryReads(bucketSnapshot);
      recordQueryReads(progressSnapshot);
      mergeBucketSnapshot(bucketSnapshot, forceFull);
      mergeProgressSnapshot(progressSnapshot, progressSchema, fullProgress);
      bucketsLoaded = true;
      progressLoaded = true;
      lastRemoteSignature = "";
      saveCacheMetadata(forceFull);
      publishReadBudget();
      hasServerState = true;
      firstServerRefreshComplete = true;
      setInitialSyncPending(false);
      applyAvailableRemote();
      if (progressSchema < 4 && operator && !remoteStateData?.resetting) migrateProgressToV4(progressSnapshot, progressSchema);
      return true;
    } catch (error) {
      console.error("Economic Firebase refresh failed", error);
      const firstFailure = !firstServerRefreshComplete;
      if (firstFailure) {
        firstServerRefreshComplete = true;
        setInitialSyncPending(false);
        applyAvailableRemote();
      }
      const cachedAt = remoteStateData?.updatedAt;
      setStatus(
        cachedAt
          ? `Dados locais · ${dateTimeLabel(cachedAt)} · conexão online indisponível`
          : "Dados locais · conexão online indisponível",
        "error",
      );
      return false;
    } finally {
      refreshing = false;
      scheduleEconomicRefresh();
    }
  }

  function scheduleEconomicRefresh(delay = ECONOMIC_REFRESH_MS) {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = null;
    if (document.visibilityState === "hidden") return;
    refreshTimer = setTimeout(() => refreshFromServer(), delay);
  }

  function startEconomicSync() {
    setInitialSyncPending(true);
    setStatus("Atualizando os dados online...", "pending");
    loadCachedData().finally(() => refreshFromServer());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = null;
        return;
      }
      const elapsed = Date.now() - Number(readBudget.lastRefreshAt || 0);
      if (elapsed >= ECONOMIC_REFRESH_MS) refreshFromServer();
      else scheduleEconomicRefresh(ECONOMIC_REFRESH_MS - elapsed);
    });
    window.addEventListener("online", () => refreshFromServer());
    window.kaRefreshOnlineNow = () => refreshFromServer({ manual: true });
  }

  async function boot() {
    ensureStatusUi();
    window.pcmLogin = login;
    window.pcmLogout = logout;
    const adminButton = document.getElementById("pcmAdminBtn");
    if (adminButton) {
      adminButton.dataset.onlineReady = "1";
      adminButton.disabled = false;
      adminButton.removeAttribute("aria-busy");
      adminButton.title = "Entrar com a conta segura de edição";
    }
    window.kaClearSharedActivities = clearSharedActivities;
    window.kaRestoreShutdownBackup = restoreShutdownBackup;
    window.kaShutdownBackup = async () => {
      if (!operator || saving || dirty || pendingActivitySave) throw new Error("Aguarde a confirmação das alterações antes de baixar o JSON.");
      const refreshed = await refreshFromServer({manual: true, forceFull: true});
      const assembled = refreshed && assembleRemoteState(true);
      if (!assembled || remoteStateData?.resetting) throw new Error("Não foi possível conferir toda a base online. Tente novamente.");
      return {...buildState(), ...assembled.state, schema:"ka_shutdown_backup_v1"};
    };
    window.kaCanImportShutdownActivity = (activity) => activityInShutdownWindow(activity,
      remoteStateData?.baseState?.shutdownControl?.find((record) => record.id === "shutdown-window"));
    window.kaForecastShutdownActivities = forecastShutdownActivities;
    window.kaSetShutdownControl = async (records) => {
      if (!operator || !hasServerState || requireFreshState || remoteStateData?.resetting) throw new Error("A base de edição está indisponível.");
      const previous = window.kaShutdownControl;
      window.kaShutdownControl = clone(records);
      try {
        const saved = await flushSharedChanges();
        await refreshFromServer({manual:true});
        return saved;
      } catch (error) {
        window.kaShutdownControl = previous;
        window.dispatchEvent(new Event("ka:shutdown-state"));
        throw error;
      }
    };
    window.kaSaveSharedNow = flushSharedChanges;
    window.kaScheduleSharedSave = scheduleSave;
    window.kaLoginDiscipline = loginDiscipline;
    window.kaLogoutDiscipline = logout;
    window.kaSaveDisciplineProgress = saveDisciplineProgress;
    window.kaReleasePendingRemote = applyAvailableRemote;
    window.kaDisciplineEmail = disciplineEmail;
    try { await setPersistence(auth, browserLocalPersistence); } catch {}
    const user = await waitForAuth();
    operator = user?.email === OPERATOR_EMAIL;
    if (user && !operator) {
      try {
        const saved = JSON.parse(localStorage.getItem("ka_discipline_session") || "null");
        if (saved && (saved.email === user.email || (saved.anonymous && user.isAnonymous))) {
          disciplineSession = saved;
          disciplineEditor = true;
        }
      } catch {}
    }
    try { operatorName = operator ? (localStorage.getItem("ka_operator_name") || "Operador PCM") : ""; } catch {
      operatorName = operator ? "Operador PCM" : "";
    }

    if (operator) {
      editorSessionId = savedEditorSessionId();
      if (!editorSessionId) {
        editorSessionId = createEditorSessionId();
        try { sessionStorage.setItem("ka_editor_session", editorSessionId); } catch {}
      }
    }
    if (disciplineEditor && !editorSessionId) {
      editorSessionId = savedEditorSessionId() || createEditorSessionId();
      try { sessionStorage.setItem("ka_editor_session", editorSessionId); } catch {}
    }

    let localAdmin = false;
    try { localAdmin = sessionStorage.getItem("pcm_admin") === "1"; } catch {}
    if (localAdmin !== operator) {
      try { sessionStorage.setItem("pcm_admin", operator ? "1" : "0"); } catch {}
    }
    if (typeof window.kaApplyOnlineAdminRole === "function") {
      window.kaApplyOnlineAdminRole(operator);
    } else {
      document.body.classList.toggle("admin-mode", operator);
      if (!operator) document.body.classList.remove("bloq-admin-mode");
    }

    publishDisciplineSession();
    installSaveHooks();
    startEconomicSync();
  }

  boot();
})();
