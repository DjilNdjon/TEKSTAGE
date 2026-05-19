// ---- GESTION DU STOCKAGE ----
const STORAGE_KEY = "autoentreprise_db_v1";
const PASSWORD_KEY = "autoentreprise_pwd_v1";
const SESSION_KEY = "autoentreprise_session_v1";
const USER_KEY = "autoentreprise_user_v1";
const AUTO_BACKUP_DATE_KEY = "tekstage_auto_backup_date_v1";
const BACKUP_HANDLE_DB = "tekstage_backup_handle_v1";
const BACKUP_HANDLE_STORE = "backup_handles";
const AUTO_BACKUP_HANDLE_KEY = "auto_backup_file";
const SEND_DEVIS_ENDPOINT = "/api/send-devis"; // Remplace par l'URL de ton backend (ex: http://localhost:3000/api/send-devis)
let showAuthOverlayFn = null;
let devisDraftItems = [];
let factureDraftItems = [];
let devisDraftPayments = [];
let factureDraftPayments = [];
let editingDevisIndex = null;
let editingFactureIndex = null;
let editingClientIndex = null;
let activeClientDetailIndex = null;
let pendingOptionIndex = null;

let db = {
  clients: [],
  devis: [],
  factures: [],
  prestations: []
};
let filterFacturesByMonth = null;
let calendarState = { mode: "month", anchor: null };
let autoBackupFileHandle = null;
let devisStatusFilter = "all";
let factureStatusFilter = "all";
let applyingCloudDb = false;
let cloudSaveTimer = null;
const tableSortState = {
  devis: { key: "datePresta", direction: "asc" },
  factures: { key: "datePresta", direction: "asc" }
};

const DEVIS_STATUSES = [
  { value: "option", label: "Option", className: "is-option" },
  { value: "reservation", label: "Réservation", className: "is-reservation" },
  { value: "transformed", label: "Transformé", className: "is-transformed" },
  { value: "cancelled", label: "Annulé", className: "is-cancelled" }
];

const FACTURE_STATUSES = [
  { value: "a_envoyer", label: "À envoyer", className: "is-draft" },
  { value: "envoyee", label: "Envoyée", className: "is-sent" },
  { value: "payee", label: "Payée", className: "is-paid" },
  { value: "en_retard", label: "En retard", className: "is-late" }
];

function loadDb() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    db = {
      clients: Array.isArray(parsed.clients) ? parsed.clients : [],
      devis: Array.isArray(parsed.devis) ? parsed.devis : [],
      factures: Array.isArray(parsed.factures) ? parsed.factures : [],
      prestations: Array.isArray(parsed.prestations) ? parsed.prestations : []
    };
    migrateStatuses();
  } catch (e) {
    console.warn("Impossible de charger la base locale", e);
  }
}

function saveDb() {
  migrateStatuses();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  maybeRunAutoBackup();
  queueCloudSave();
}

function queueCloudSave() {
  if (applyingCloudDb || !window.TEKSTAGE_CLOUD?.save) return;
  clearTimeout(cloudSaveTimer);
  cloudSaveTimer = setTimeout(() => {
    window.TEKSTAGE_CLOUD.save(db).catch(err => {
      console.warn("Sauvegarde Firestore impossible", err);
    });
  }, 400);
}

function applyCloudDb(remoteData) {
  const imported = sanitizeImportedDb(remoteData);
  if (!imported) return;
  const current = JSON.stringify(db);
  const incoming = JSON.stringify(imported);
  if (current === incoming) return;
  applyingCloudDb = true;
  db = imported;
  migrateStatuses();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  applyingCloudDb = false;
  renderAll();
}

async function setupCloudSync() {
  if (!window.TEKSTAGE_CLOUD?.init) return;
  try {
    const result = await window.TEKSTAGE_CLOUD.init({
      onRemoteData: applyCloudDb
    });
    if (result?.enabled) {
      queueCloudSave();
    }
  } catch (err) {
    console.warn("Initialisation Firebase impossible", err);
  }
}

function getStatusMeta(list, value) {
  return list.find(status => status.value === value) || list[0];
}

function getClientName(clientIndex) {
  return db.clients[clientIndex]?.nom || "Client supprime";
}

function isFactureLate(facture) {
  if (!facture || facture.payee || facture.statut === "payee") return false;
  if (!facture.date) return false;
  const d = new Date(facture.date + "T00:00:00");
  if (Number.isNaN(d.getTime())) return false;
  return (new Date() - d) / (1000 * 60 * 60 * 24) > 30;
}

function normalizeDevisStatus(devis) {
  const raw = String(devis?.statut || "").trim().toLowerCase();
  if (raw === "transformed" || raw === "transforme" || raw === "transformé") return "transformed";
  if (raw === "reservation" || raw === "réservation") return "reservation";
  if (raw === "cancelled" || raw === "annule" || raw === "annulé") return "cancelled";
  if (devis?.optionValidee) return "reservation";
  return "option";
}

function normalizeFactureStatus(facture) {
  const raw = String(facture?.statut || "").trim().toLowerCase();
  if (raw === "payee" || raw === "payée" || raw === "paye" || raw === "payé") return "payee";
  if (raw === "en_retard" || raw === "retard" || raw === "en retard") return "en_retard";
  if (raw === "envoyee" || raw === "envoyée" || raw === "envoye" || raw === "envoyé") return "envoyee";
  if (raw === "a_envoyer" || raw === "à envoyer" || raw === "a envoyer") return "a_envoyer";
  if (facture?.payee) return "payee";
  if (isFactureLate(facture)) return "en_retard";
  return "a_envoyer";
}

function migrateStatuses() {
  let changed = false;
  db.devis.forEach(devis => {
    if ((!Array.isArray(devis.payments) || !devis.payments.length) && Number(devis.acompte || 0) > 0) {
      devis.payments = [{ date: devis.date || getToday(), amount: Number(devis.acompte) || 0, note: "Acompte" }];
      changed = true;
    }
    const status = normalizeDevisStatus(devis);
    const acompte = getAcompte(devis);
    const solde = getSolde(devis);
    if (devis.acompte !== acompte) {
      devis.acompte = acompte;
      changed = true;
    }
    if (devis.solde !== solde) {
      devis.solde = solde;
      changed = true;
    }
    if (devis.statut !== status) {
      devis.statut = status;
      changed = true;
    }
    const shouldValidate = status === "reservation" || status === "transformed";
    if (devis.optionValidee !== shouldValidate) {
      devis.optionValidee = shouldValidate;
      changed = true;
    }
  });
  db.factures.forEach(facture => {
    if ((!Array.isArray(facture.payments) || !facture.payments.length) && Number(facture.acompte || 0) > 0) {
      facture.payments = [{ date: facture.date || getToday(), amount: Number(facture.acompte) || 0, note: "Acompte" }];
      changed = true;
    }
    const status = normalizeFactureStatus(facture);
    const acompte = getAcompte(facture);
    const solde = getSolde(facture, status === "payee");
    if (facture.acompte !== acompte) {
      facture.acompte = acompte;
      changed = true;
    }
    if (facture.solde !== solde) {
      facture.solde = solde;
      changed = true;
    }
    if (facture.statut !== status) {
      facture.statut = status;
      changed = true;
    }
    const shouldBePaid = status === "payee";
    if (facture.payee !== shouldBePaid) {
      facture.payee = shouldBePaid;
      changed = true;
    }
  });
  if (changed) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  }
}

function sanitizeImportedDb(data) {
  const source = data && data.data ? data.data : data;
  if (!source || typeof source !== "object") return null;
  return {
    clients: Array.isArray(source.clients) ? source.clients : [],
    devis: Array.isArray(source.devis) ? source.devis : [],
    factures: Array.isArray(source.factures) ? source.factures : [],
    prestations: Array.isArray(source.prestations) ? source.prestations : []
  };
}

function createBackupPayload() {
  return {
    app: "TEKSTAGE",
    type: "backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    data: db
  };
}

function exportFullBackup(options = {}) {
  const { automatic = false } = options;
  const payload = createBackupPayload();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = automatic ? `tekstage-auto-sauvegarde-${getToday()}.json` : `tekstage-sauvegarde-${getToday()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function openBackupHandleDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("IndexedDB indisponible"));
      return;
    }
    const request = indexedDB.open(BACKUP_HANDLE_DB, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(BACKUP_HANDLE_STORE)) {
        database.createObjectStore(BACKUP_HANDLE_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function getStoredAutoBackupHandle() {
  return openBackupHandleDb().then(database => new Promise((resolve, reject) => {
    const tx = database.transaction(BACKUP_HANDLE_STORE, "readonly");
    const request = tx.objectStore(BACKUP_HANDLE_STORE).get(AUTO_BACKUP_HANDLE_KEY);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => database.close();
    tx.onerror = () => database.close();
  }));
}

function storeAutoBackupHandle(handle) {
  return openBackupHandleDb().then(database => new Promise((resolve, reject) => {
    const tx = database.transaction(BACKUP_HANDLE_STORE, "readwrite");
    tx.objectStore(BACKUP_HANDLE_STORE).put(handle, AUTO_BACKUP_HANDLE_KEY);
    tx.oncomplete = () => {
      database.close();
      resolve();
    };
    tx.onerror = () => {
      database.close();
      reject(tx.error);
    };
  }));
}

async function loadAutoBackupHandle() {
  try {
    autoBackupFileHandle = await getStoredAutoBackupHandle();
  } catch (err) {
    console.warn("Impossible de retrouver le fichier de sauvegarde automatique", err);
  }
}

async function ensureBackupFilePermission(handle) {
  const options = { mode: "readwrite" };
  if ((await handle.queryPermission(options)) === "granted") return true;
  return (await handle.requestPermission(options)) === "granted";
}

async function writeBackupToFileHandle(handle) {
  const allowed = await ensureBackupFilePermission(handle);
  if (!allowed) throw new Error("Permission refusee");
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(createBackupPayload(), null, 2));
  await writable.close();
  localStorage.setItem(AUTO_BACKUP_DATE_KEY, getToday());
}

async function chooseAutoBackupFile() {
  if (!window.showSaveFilePicker) {
    alert("Ton navigateur ne permet pas l'ecriture directe dans un dossier. Utilise Chrome ou Edge, ou garde l'export manuel.");
    return;
  }
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: "tekstage-derniere-sauvegarde.json",
      types: [
        {
          description: "Sauvegarde TEKSTAGE",
          accept: { "application/json": [".json"] }
        }
      ]
    });
    autoBackupFileHandle = handle;
    await storeAutoBackupHandle(handle);
    await writeBackupToFileHandle(handle);
    alert("Fichier de sauvegarde automatique configure. L'app ecrasera ce fichier avec la derniere sauvegarde.");
  } catch (err) {
    if (err && err.name === "AbortError") return;
    console.error(err);
    alert("Impossible de configurer ce fichier de sauvegarde automatique.");
  }
}

function maybeRunAutoBackup() {
  const today = getToday();
  if (autoBackupFileHandle) {
    writeBackupToFileHandle(autoBackupFileHandle).catch(err => {
      console.warn("Sauvegarde automatique fichier impossible", err);
      if (localStorage.getItem(AUTO_BACKUP_DATE_KEY) !== today && (!navigator.userActivation || navigator.userActivation.isActive)) {
        localStorage.setItem(AUTO_BACKUP_DATE_KEY, today);
        exportFullBackup({ automatic: true });
      }
    });
    return;
  }
  if (localStorage.getItem(AUTO_BACKUP_DATE_KEY) === today) return;
  if (navigator.userActivation && !navigator.userActivation.isActive) return;
  localStorage.setItem(AUTO_BACKUP_DATE_KEY, today);
  exportFullBackup({ automatic: true });
}

function forceAutoBackupNow() {
  if (autoBackupFileHandle) {
    return writeBackupToFileHandle(autoBackupFileHandle);
  }
  exportFullBackup({ automatic: true });
  localStorage.setItem(AUTO_BACKUP_DATE_KEY, getToday());
  return Promise.resolve();
}

function importFullBackupFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || ""));
      const imported = sanitizeImportedDb(parsed);
      if (!imported) {
        alert("Fichier de sauvegarde invalide.");
        return;
      }
      const ok = confirm("Importer cette sauvegarde ? Les données actuelles seront remplacées.");
      if (!ok) return;
      db = imported;
      saveDb();
      filterFacturesByMonth = null;
      calendarState.anchor = getToday();
      calendarState.mode = "month";
      renderAll();
      alert("Sauvegarde importée avec succès.");
    } catch (err) {
      console.error(err);
      alert("Impossible de lire ce fichier de sauvegarde.");
    }
  };
  reader.readAsText(file);
}

// ---- INIT ----
loadDb();
document.addEventListener("DOMContentLoaded", () => {
  loadAutoBackupHandle();
  setupCloudSync();
  setupNavigation();
  setupNavToggle();
  setupAuth();
  setupLogoutButton();
  renderAll();
  setupForms();
  setupExportButtons();
  setupBackupButtons();
  setupOptionConfirmModal();
  setupClientDetailModal();
});

const MONTHS = ["Jan", "Fev", "Mar", "Avr", "Mai", "Juin", "Juil", "Aou", "Sep", "Oct", "Nov", "Dec"];

function getToday() {
  const d = new Date();
  return formatDateLocal(d);
}

function formatDateLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function generateRef(prefix, collection) {
  const year = new Date().getFullYear();
  const regex = new RegExp(`^${prefix}-${year}-(\\d+)$`);
  let max = 0;
  collection.forEach(item => {
    const match = (item.ref || "").match(regex);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > max) max = n;
    }
  });
  return `${prefix}-${year}-${String(max + 1).padStart(3, "0")}`;
}

function normalizeRef(ref) {
  return String(ref || "").trim().toUpperCase();
}

function hasDuplicateRef(collection, ref, ignoreIndex = null) {
  const normalized = normalizeRef(ref);
  return collection.some((item, index) => {
    if (ignoreIndex !== null && index === ignoreIndex) return false;
    return normalizeRef(item.ref) === normalized;
  });
}

function validateUniqueRef(collection, ref, label, ignoreIndex = null) {
  if (!ref) return false;
  if (!hasDuplicateRef(collection, ref, ignoreIndex)) return true;
  alert(`${label} ${ref} existe déjà. Choisis une autre référence.`);
  return false;
}

function getGCalRange(dateStr) {
  if (!dateStr) return null;
  const [y, m, d] = dateStr.split("-").map(n => parseInt(n, 10));
  if (![y, m, d].every(n => Number.isFinite(n))) return null;
  const start = `${y.toString().padStart(4, "0")}${m.toString().padStart(2, "0")}${d
    .toString()
    .padStart(2, "0")}`;
  const endDate = new Date(y, m - 1, d + 1); // local, end exclusive
  const end = `${endDate.getFullYear().toString().padStart(4, "0")}${(endDate.getMonth() + 1)
    .toString()
    .padStart(2, "0")}${endDate.getDate().toString().padStart(2, "0")}`;
  return { start, end };
}

function getTargetYear() {
  const now = new Date();
  const years = db.factures
    .filter(f => f.date)
    .map(f => {
      const d = new Date(f.date + "T00:00:00");
      return Number.isNaN(d.getTime()) ? null : d.getFullYear();
    })
    .filter(y => y !== null);
  return years.length ? Math.max(...years) : now.getFullYear();
}

function getPrestationMonthKey(item) {
  if (!item?.datePresta) return "no-date";
  const d = new Date(item.datePresta + "T00:00:00");
  if (Number.isNaN(d.getTime())) return "no-date";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function getPrestationMonthLabel(key) {
  if (key === "no-date") return "Sans date de prestation";
  const [year, month] = key.split("-").map(n => parseInt(n, 10));
  if (!Number.isFinite(year) || !Number.isFinite(month)) return "Sans date de prestation";
  return `${MONTHS[month - 1]} ${year}`;
}

function getSortDateValue(item) {
  const date = item?.datePresta || item?.date || "";
  const d = date ? new Date(date + "T00:00:00") : null;
  return d && !Number.isNaN(d.getTime()) ? d.getTime() : Number.MAX_SAFE_INTEGER;
}

function compareTableValues(a, b) {
  if (typeof a === "number" || typeof b === "number") {
    return (Number(a) || 0) - (Number(b) || 0);
  }
  return String(a ?? "").localeCompare(String(b ?? ""), "fr", { numeric: true, sensitivity: "base" });
}

function getStatusIndex(list, value) {
  const index = list.findIndex(item => item.value === value);
  return index === -1 ? list.length : index;
}

function getMonthSortValue(key) {
  if (key === "no-date") return Number.MAX_SAFE_INTEGER;
  const [year, month] = key.split("-").map(n => parseInt(n, 10));
  if (!Number.isFinite(year) || !Number.isFinite(month)) return Number.MAX_SAFE_INTEGER;
  return year * 100 + month;
}

function getDevisSortValue(d, key) {
  if (key === "ref") return d.ref || "";
  if (key === "client") return getClientName(d.clientIndex);
  if (key === "montant") return Number(d.montant || 0);
  if (key === "status") return getStatusIndex(DEVIS_STATUSES, normalizeDevisStatus(d));
  return getSortDateValue(d);
}

function getFactureSortValue(f, key) {
  if (key === "ref") return f.ref || "";
  if (key === "client") return getClientName(f.clientIndex);
  if (key === "montant") return Number(f.montant || 0);
  if (key === "status") return getStatusIndex(FACTURE_STATUSES, normalizeFactureStatus(f));
  return getSortDateValue({ ...f, datePresta: getFactureDatePresta(f) });
}

function sortTableItemsByMonth(items, type) {
  const state = tableSortState[type];
  const direction = state.direction === "desc" ? -1 : 1;
  return items.sort((a, b) => {
    const monthA =
      type === "devis"
        ? getPrestationMonthKey(a.d)
        : getPrestationMonthKey({ ...a.f, datePresta: getFactureDatePresta(a.f) });
    const monthB =
      type === "devis"
        ? getPrestationMonthKey(b.d)
        : getPrestationMonthKey({ ...b.f, datePresta: getFactureDatePresta(b.f) });
    const monthCompare = getMonthSortValue(monthA) - getMonthSortValue(monthB);
    if (monthCompare !== 0) return state.key === "datePresta" ? monthCompare * direction : monthCompare;
    const valueA = type === "devis" ? getDevisSortValue(a.d, state.key) : getFactureSortValue(a.f, state.key);
    const valueB = type === "devis" ? getDevisSortValue(b.d, state.key) : getFactureSortValue(b.f, state.key);
    return compareTableValues(valueA, valueB) * direction;
  });
}

function updateTableSortButtons(type) {
  const state = tableSortState[type];
  document.querySelectorAll(`.table-sort[data-table-sort="${type}"]`).forEach(btn => {
    const active = btn.dataset.sortKey === state.key;
    btn.classList.toggle("active", active);
    btn.dataset.direction = active ? state.direction : "";
  });
}

function setupTableSortButtons(type, renderFn) {
  document.querySelectorAll(`.table-sort[data-table-sort="${type}"]`).forEach(btn => {
    if (btn._listenerAttached) return;
    btn.addEventListener("click", () => {
      const key = btn.dataset.sortKey;
      if (tableSortState[type].key === key) {
        tableSortState[type].direction = tableSortState[type].direction === "asc" ? "desc" : "asc";
      } else {
        tableSortState[type] = { key, direction: key === "montant" ? "desc" : "asc" };
      }
      renderFn();
    });
    btn._listenerAttached = true;
  });
}

function setupStatusFilters(containerId, attr, currentValue, onChange) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.querySelectorAll("button").forEach(btn => {
    const value = btn.getAttribute(attr);
    btn.classList.toggle("active", value === currentValue);
    if (btn._listenerAttached) return;
    btn.addEventListener("click", () => onChange(value));
    btn._listenerAttached = true;
  });
}

function getDateRangeLabel(start, end) {
  if (!start) return "";
  if (!end || end === start) return start;
  return `${start} -> ${end}`;
}

function getDateRangeDays(start, end) {
  if (!start) return [];
  const startDate = new Date(start + "T00:00:00");
  const endDate = new Date((end || start) + "T00:00:00");
  if (Number.isNaN(startDate.getTime())) return [];
  if (Number.isNaN(endDate.getTime()) || endDate < startDate) return [start];
  const days = [];
  const cursor = new Date(startDate);
  while (cursor <= endDate) {
    days.push(formatDateLocal(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

function getLinkedDevisForFacture(facture) {
  if (!facture) return null;
  if (facture.sourceDevisRef) {
    const linked = db.devis.find(devis => devis.ref === facture.sourceDevisRef);
    if (linked) return linked;
  }
  const expectedRefs = [];
  if (facture.ref) {
    expectedRefs.push(facture.ref.replace(/^FAC-/, "DEV-"));
    expectedRefs.push(facture.ref.replace(/^FAC/, "DEV"));
  }
  const byRef = db.devis.find(devis => expectedRefs.includes(devis.ref));
  if (byRef) return byRef;
  return db.devis.find(devis => {
    if (!devis.datePresta) return false;
    return (
      devis.clientIndex === facture.clientIndex &&
      Number(devis.montant || 0) === Number(facture.montant || 0) &&
      (devis.desc || "") === (facture.desc || "")
    );
  });
}

function getFactureDatePresta(facture) {
  return facture?.datePresta || getLinkedDevisForFacture(facture)?.datePresta || "";
}

function getFactureDatePrestaFin(facture) {
  return facture?.datePrestaFin || getLinkedDevisForFacture(facture)?.datePrestaFin || "";
}

function backfillFactureDatePrestas() {
  let changed = false;
  db.factures.forEach(facture => {
    if (facture.datePresta) return;
    const datePresta = getLinkedDevisForFacture(facture)?.datePresta || "";
    if (!datePresta) return;
    facture.datePresta = datePresta;
    changed = true;
  });
  if (changed) saveDb();
}

function addMonthGroupRow(tbody, label, colspan, count, total) {
  const tr = document.createElement("tr");
  tr.className = "month-group-row";
  tr.innerHTML = `
    <td colspan="${colspan}">
      <span>${label}</span>
      <small>${count} ligne${count > 1 ? "s" : ""} - ${total.toFixed(2)} EUR</small>
    </td>
  `;
  tbody.appendChild(tr);
}

function addEmptyTableRow(tbody, colspan, message) {
  const tr = document.createElement("tr");
  tr.className = "empty-table-row";
  tr.innerHTML = `<td colspan="${colspan}">${message}</td>`;
  tbody.appendChild(tr);
}

function renderFacturesFilterInfo(info) {
  if (!info || !filterFacturesByMonth) return;
  const label = `${MONTHS[filterFacturesByMonth.month]} ${filterFacturesByMonth.year}`;
  info.innerHTML = `
    Filtre: factures de ${label}
    <button id="clear-facture-filter" style="margin-left:8px;">Voir toutes</button>
  `;
  const btn = document.getElementById("clear-facture-filter");
  if (btn) {
    btn.addEventListener("click", () => {
      filterFacturesByMonth = null;
      renderFactures();
    });
  }
}

function openOptionConfirmModal(index) {
  const devis = db.devis[index];
  const modal = document.getElementById("option-confirm-modal");
  const text = document.getElementById("option-confirm-text");
  if (!devis || !modal) return;
  pendingOptionIndex = index;
  if (text) {
    const client = db.clients[devis.clientIndex]?.nom || "Client supprimé";
    const dateLabel = getDateRangeLabel(devis.datePresta, devis.datePrestaFin);
    text.textContent = `${devis.ref} - ${client} - ${dateLabel || "date non renseignée"}`;
  }
  modal.classList.remove("is-hidden");
  modal.setAttribute("aria-hidden", "false");
  document.body.classList.add("modal-open");
}

function closeOptionConfirmModal() {
  const modal = document.getElementById("option-confirm-modal");
  if (!modal) return;
  pendingOptionIndex = null;
  modal.classList.add("is-hidden");
  modal.setAttribute("aria-hidden", "true");
  if (document.querySelectorAll(".modal-overlay:not(.is-hidden)").length === 0) {
    document.body.classList.remove("modal-open");
  }
}

function confirmPendingOption() {
  const devis = db.devis[pendingOptionIndex];
  if (!devis || devis.optionValidee) {
    closeOptionConfirmModal();
    return;
  }
  devis.optionValidee = true;
  devis.statut = "reservation";
  saveDb();
  closeOptionConfirmModal();
  renderAll();
}

function setupOptionConfirmModal() {
  const modal = document.getElementById("option-confirm-modal");
  const yes = document.getElementById("option-confirm-yes");
  const no = document.getElementById("option-confirm-no");
  const close = document.getElementById("option-confirm-close");
  if (yes) yes.addEventListener("click", confirmPendingOption);
  if (no) no.addEventListener("click", closeOptionConfirmModal);
  if (close) close.addEventListener("click", closeOptionConfirmModal);
  if (modal) {
    modal.addEventListener("click", e => {
      if (e.target === modal) closeOptionConfirmModal();
    });
  }
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && modal && !modal.classList.contains("is-hidden")) {
      closeOptionConfirmModal();
    }
  });
}

function setupBackupButtons() {
  const exportBtn = document.getElementById("export-backup");
  const importBtn = document.getElementById("import-backup");
  const autoFileBtn = document.getElementById("choose-auto-backup-file");
  const fileInput = document.getElementById("backup-file");
  if (exportBtn) {
    exportBtn.addEventListener("click", exportFullBackup);
  }
  if (autoFileBtn) {
    autoFileBtn.addEventListener("click", chooseAutoBackupFile);
  }
  if (importBtn && fileInput) {
    importBtn.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      importFullBackupFile(fileInput.files?.[0]);
      fileInput.value = "";
    });
  }
}

function updateFacturesSummary(items) {
  const countEl = document.getElementById("factures-count");
  const paidEl = document.getElementById("factures-paid-total");
  const unpaidEl = document.getElementById("factures-unpaid-total");
  const factures = items.map(item => item.f);
  const paid = factures.reduce((sum, f) => sum + (normalizeFactureStatus(f) === "payee" ? Number(f.montant || 0) : getAcompte(f)), 0);
  const unpaid = factures.reduce((sum, f) => sum + getSolde(f, normalizeFactureStatus(f) === "payee"), 0);
  if (countEl) countEl.textContent = String(factures.length);
  if (paidEl) paidEl.textContent = paid.toFixed(2) + " EUR";
  if (unpaidEl) unpaidEl.textContent = unpaid.toFixed(2) + " EUR";
}

function updateDevisSummary(items) {
  const countEl = document.getElementById("devis-count");
  const totalEl = document.getElementById("devis-total");
  const openEl = document.getElementById("devis-open-count");
  const devis = items.map(item => item.d);
  const total = devis.reduce((sum, d) => sum + (Number(d.montant || 0) || 0), 0);
  const openCount = devis.filter(d => normalizeDevisStatus(d) === "option").length;
  if (countEl) countEl.textContent = String(devis.length);
  if (totalEl) totalEl.textContent = total.toFixed(2) + " EUR";
  if (openEl) openEl.textContent = String(openCount);
}

// ---- NAVIGATION ----
function setupNavigation() {
  const items = document.querySelectorAll(".sidebar li");
  const views = document.querySelectorAll(".view");

  items.forEach(item => {
    item.addEventListener("click", () => {
      items.forEach(i => i.classList.remove("active"));
      item.classList.add("active");

      const target = item.getAttribute("data-view");
      views.forEach(v => v.classList.remove("active"));
      document.getElementById(`view-${target}`).classList.add("active");

      // Close nav on mobile after selection
      if (window.innerWidth <= 900) {
        const sidebar = document.querySelector(".sidebar");
        if (sidebar) sidebar.classList.remove("open");
        document.body.classList.remove("nav-open");
      }
    });
  });
}

function setView(viewName) {
  const items = document.querySelectorAll(".sidebar li");
  const views = document.querySelectorAll(".view");
  items.forEach(i => {
    i.classList.toggle("active", i.getAttribute("data-view") === viewName);
  });
  views.forEach(v => v.classList.remove("active"));
  const target = document.getElementById(`view-${viewName}`);
  if (target) target.classList.add("active");
}

function setupNavToggle() {
  const toggle = document.getElementById("toggle-nav");
  const sidebar = document.querySelector(".sidebar");
  if (!toggle || !sidebar) return;

  toggle.addEventListener("click", () => {
    sidebar.classList.toggle("open");
    document.body.classList.toggle("nav-open", sidebar.classList.contains("open"));
  });
}

function setupAuth() {
  const overlay = document.getElementById("auth-overlay");
  const logoutBtn = document.getElementById("auth-logout");
  // Supprime l'ancienne auth et garde l'app toujours déverrouillée.
  localStorage.removeItem(PASSWORD_KEY);
  localStorage.removeItem(USER_KEY);
  sessionStorage.setItem(SESSION_KEY, "1");

  if (overlay) overlay.classList.add("hidden");
  if (logoutBtn) logoutBtn.style.display = "none";

  // Evite tout affichage futur de l'overlay.
  showAuthOverlayFn = () => {};
}

function setNextRefs() {
  const devisRefInput = document.getElementById("devis-ref");
  if (devisRefInput && !devisRefInput.value.trim()) {
    devisRefInput.value = generateRef("DEV", db.devis);
  }
  const devisDateInput = document.getElementById("devis-date");
  if (devisDateInput && !devisDateInput.value) {
    devisDateInput.value = getToday();
  }
  const factureRefInput = document.getElementById("facture-ref");
  if (factureRefInput && !factureRefInput.value.trim()) {
    factureRefInput.value = generateRef("FAC", db.factures);
  }
  const factureDateInput = document.getElementById("facture-date");
  if (factureDateInput && !factureDateInput.value) {
    factureDateInput.value = getToday();
  }
}

function setupLogoutButton() {
  const btn = document.getElementById("logout-app");
  if (!btn) return;
  // Plus de déconnexion : on masque le bouton.
  btn.style.display = "none";
}

function renderDevisItemsPreview() {
  const itemsPreview = document.getElementById("devis-items-preview");
  if (!itemsPreview) return;
  if (!devisDraftItems.length) {
    itemsPreview.innerHTML = "<p style='color: var(--muted);'>Aucune ligne pour l'instant.</p>";
    return;
  }

  const escapeHtml = val =>
    String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const rows = devisDraftItems
    .map((it, idx) => {
      const qty = Number(it.qty) || 0;
      const price = Number(it.price) || 0;
      const total = qty * price;
      return `
        <tr>
          <td>
            <input type="text" class="devis-item-desc-input" data-idx="${idx}" value="${escapeHtml(
              it.desc || ""
            )}">
          </td>
          <td>
            <input type="number" class="devis-item-qty-input" data-idx="${idx}" step="1" min="1" value="${qty}">
          </td>
          <td>
            <input type="number" class="devis-item-price-input" data-idx="${idx}" step="0.01" min="0" value="${price}">
          </td>
          <td class="devis-item-total" data-idx="${idx}">${total.toFixed(2)} EUR</td>
          <td><button type="button" data-idx="${idx}" class="btn-remove-item">X</button></td>
        </tr>`;
    })
    .join("");
  itemsPreview.innerHTML = `
    <table>
      <thead>
        <tr><th>Désignation</th><th>Qté</th><th>PU</th><th>Total</th><th></th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
  itemsPreview.querySelectorAll(".btn-remove-item").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.getAttribute("data-idx"), 10);
      devisDraftItems.splice(idx, 1);
      renderDevisItemsPreview();
      updateDevisTotal();
    });
  });

  itemsPreview.querySelectorAll(".devis-item-desc-input").forEach(input => {
    input.addEventListener("input", () => {
      const idx = parseInt(input.getAttribute("data-idx"), 10);
      if (!Number.isNaN(idx) && devisDraftItems[idx]) {
        devisDraftItems[idx].desc = input.value.trim();
      }
    });
  });

  itemsPreview.querySelectorAll(".devis-item-qty-input").forEach(input => {
    input.addEventListener("input", () => {
      const idx = parseInt(input.getAttribute("data-idx"), 10);
      if (Number.isNaN(idx) || !devisDraftItems[idx]) return;
      const qty = parseFloat(input.value || "0");
      devisDraftItems[idx].qty = Number.isNaN(qty) ? 0 : qty;
      const cell = itemsPreview.querySelector(`.devis-item-total[data-idx="${idx}"]`);
      if (cell) {
        const price = Number(devisDraftItems[idx].price) || 0;
        cell.textContent = (devisDraftItems[idx].qty * price).toFixed(2) + " EUR";
      }
      updateDevisTotal();
    });
  });

  itemsPreview.querySelectorAll(".devis-item-price-input").forEach(input => {
    input.addEventListener("input", () => {
      const idx = parseInt(input.getAttribute("data-idx"), 10);
      if (Number.isNaN(idx) || !devisDraftItems[idx]) return;
      const price = parseFloat(input.value || "0");
      devisDraftItems[idx].price = Number.isNaN(price) ? 0 : price;
      const cell = itemsPreview.querySelector(`.devis-item-total[data-idx="${idx}"]`);
      if (cell) {
        const qty = Number(devisDraftItems[idx].qty) || 0;
        cell.textContent = (qty * devisDraftItems[idx].price).toFixed(2) + " EUR";
      }
      updateDevisTotal();
    });
  });
}

function resetDevisItems() {
  devisDraftItems = [];
  renderDevisItemsPreview();
  updateDevisTotal();
}

function renderFactureItemsPreview() {
  const itemsPreview = document.getElementById("facture-items-preview");
  if (!itemsPreview) return;
  if (!factureDraftItems.length) {
    itemsPreview.innerHTML = "<p style='color: var(--muted);'>Aucune ligne pour l'instant.</p>";
    return;
  }

  const escapeHtml = val =>
    String(val ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const rows = factureDraftItems
    .map((it, idx) => {
      const qty = Number(it.qty) || 0;
      const price = Number(it.price) || 0;
      const total = qty * price;
      return `
        <tr>
          <td>
            <input type="text" class="facture-item-desc-input" data-idx="${idx}" value="${escapeHtml(
              it.desc || ""
            )}">
          </td>
          <td>
            <input type="number" class="facture-item-qty-input" data-idx="${idx}" step="1" min="1" value="${qty}">
          </td>
          <td>
            <input type="number" class="facture-item-price-input" data-idx="${idx}" step="0.01" min="0" value="${price}">
          </td>
          <td class="facture-item-total" data-idx="${idx}">${total.toFixed(2)} EUR</td>
          <td><button type="button" data-idx="${idx}" class="btn-remove-facture-item">X</button></td>
        </tr>`;
    })
    .join("");

  itemsPreview.innerHTML = `
    <table>
      <thead>
        <tr><th>Désignation</th><th>Qté</th><th>PU</th><th>Total</th><th></th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;

  itemsPreview.querySelectorAll(".btn-remove-facture-item").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.getAttribute("data-idx"), 10);
      factureDraftItems.splice(idx, 1);
      renderFactureItemsPreview();
      updateFactureTotal();
    });
  });

  itemsPreview.querySelectorAll(".facture-item-desc-input").forEach(input => {
    input.addEventListener("input", () => {
      const idx = parseInt(input.getAttribute("data-idx"), 10);
      if (!Number.isNaN(idx) && factureDraftItems[idx]) {
        factureDraftItems[idx].desc = input.value.trim();
      }
    });
  });

  itemsPreview.querySelectorAll(".facture-item-qty-input").forEach(input => {
    input.addEventListener("input", () => {
      const idx = parseInt(input.getAttribute("data-idx"), 10);
      if (Number.isNaN(idx) || !factureDraftItems[idx]) return;
      const qty = parseFloat(input.value || "0");
      factureDraftItems[idx].qty = Number.isNaN(qty) ? 0 : qty;
      const cell = itemsPreview.querySelector(`.facture-item-total[data-idx="${idx}"]`);
      if (cell) {
        const price = Number(factureDraftItems[idx].price) || 0;
        cell.textContent = (factureDraftItems[idx].qty * price).toFixed(2) + " EUR";
      }
      updateFactureTotal();
    });
  });

  itemsPreview.querySelectorAll(".facture-item-price-input").forEach(input => {
    input.addEventListener("input", () => {
      const idx = parseInt(input.getAttribute("data-idx"), 10);
      if (Number.isNaN(idx) || !factureDraftItems[idx]) return;
      const price = parseFloat(input.value || "0");
      factureDraftItems[idx].price = Number.isNaN(price) ? 0 : price;
      const cell = itemsPreview.querySelector(`.facture-item-total[data-idx="${idx}"]`);
      if (cell) {
        const qty = Number(factureDraftItems[idx].qty) || 0;
        cell.textContent = (qty * factureDraftItems[idx].price).toFixed(2) + " EUR";
      }
      updateFactureTotal();
    });
  });
}

function updateFactureTotal() {
  const itemsTotal = document.getElementById("facture-items-total");
  const total = factureDraftItems.reduce((s, it) => s + it.qty * it.price, 0);
  if (itemsTotal) itemsTotal.textContent = total.toFixed(2) + " EUR";
  updatePaymentPreview("facture", total);
}

function updateDevisTotal() {
  const itemsTotal = document.getElementById("devis-items-total");
  const total = devisDraftItems.reduce((s, it) => s + it.qty * it.price, 0);
  if (itemsTotal) itemsTotal.textContent = total.toFixed(2) + " EUR";
  updatePaymentPreview("devis", total);
}

function updatePaymentPreview(type, total) {
  const payments = type === "devis" ? devisDraftPayments : factureDraftPayments;
  const pendingAmount = Number(document.getElementById(`${type}-acompte`)?.value || 0) || 0;
  const preview = document.getElementById(`${type}-solde-preview`);
  const acompte = Math.max(
    0,
    Math.min(payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0) + Math.max(0, pendingAmount), Number(total || 0))
  );
  if (preview) preview.textContent = formatMoney(Math.max(0, Number(total || 0) - acompte));
  renderPaymentsPreview(type);
}

function getDraftTotal(type) {
  const items = type === "devis" ? devisDraftItems : factureDraftItems;
  return items.reduce((s, it) => s + it.qty * it.price, 0);
}

function renderPaymentsPreview(type) {
  const payments = type === "devis" ? devisDraftPayments : factureDraftPayments;
  const box = document.getElementById(`${type}-payments-preview`);
  if (!box) return;
  if (!payments.length) {
    box.innerHTML = `<div class="payment-empty">Aucun versement enregistré.</div>`;
    return;
  }
  box.innerHTML = payments
    .map(
      (payment, idx) => `
        <div class="payment-row">
          <div>
            <strong>${formatMoney(payment.amount)}</strong>
            <span>${escapeHtml(payment.date || "-")}${payment.note ? " · " + escapeHtml(payment.note) : ""}</span>
          </div>
          <button type="button" class="btn-remove-payment" data-type="${type}" data-idx="${idx}">Suppr</button>
        </div>
      `
    )
    .join("");
  box.querySelectorAll(".btn-remove-payment").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.getAttribute("data-idx"), 10);
      if (type === "devis") devisDraftPayments.splice(idx, 1);
      else factureDraftPayments.splice(idx, 1);
      updatePaymentPreview(type, getDraftTotal(type));
    });
  });
}

function addDraftPayment(type) {
  const amountInput = document.getElementById(`${type}-acompte`);
  const dateInput = document.getElementById(`${type}-payment-date`);
  const noteInput = document.getElementById(`${type}-payment-note`);
  const amount = Number(amountInput?.value || 0);
  if (!(amount > 0)) {
    alert("Renseigne un montant de versement supérieur à 0.");
    return;
  }
  const payment = {
    date: dateInput?.value || getToday(),
    amount,
    note: (noteInput?.value || "").trim()
  };
  if (type === "devis") devisDraftPayments.push(payment);
  else factureDraftPayments.push(payment);
  if (amountInput) amountInput.value = "0";
  if (noteInput) noteInput.value = "";
  updatePaymentPreview(type, getDraftTotal(type));
}

function collectDraftPayments(type) {
  const payments = (type === "devis" ? devisDraftPayments : factureDraftPayments).map(p => ({
    date: p.date || getToday(),
    amount: Number(p.amount) || 0,
    note: p.note || ""
  }));
  const amountInput = document.getElementById(`${type}-acompte`);
  const dateInput = document.getElementById(`${type}-payment-date`);
  const noteInput = document.getElementById(`${type}-payment-note`);
  const pendingAmount = Number(amountInput?.value || 0) || 0;
  if (pendingAmount > 0) {
    payments.push({
      date: dateInput?.value || getToday(),
      amount: pendingAmount,
      note: (noteInput?.value || "").trim()
    });
  }
  return payments.filter(p => p.amount > 0);
}

function resetFactureItems() {
  factureDraftItems = [];
  renderFactureItemsPreview();
  updateFactureTotal();
}

function setDevisFormMode(isEditing) {
  const submitBtn = document.getElementById("devis-submit");
  const cancelBtn = document.getElementById("cancel-devis-edit");
  const title = document.getElementById("devis-modal-title");
  if (submitBtn) {
    submitBtn.textContent = isEditing ? "Mettre à jour le devis" : "Enregistrer le devis";
  }
  if (cancelBtn) {
    cancelBtn.textContent = isEditing ? "Annuler la modification" : "Fermer";
  }
  if (title) {
    title.textContent = isEditing ? "Modifier le devis" : "Nouveau devis";
  }
}

function openDevisModal() {
  const modal = document.getElementById("devis-modal");
  if (!modal) return;
  modal.classList.remove("is-hidden");
  modal.setAttribute("aria-hidden", "false");
  document.body.classList.add("modal-open");
  setTimeout(() => document.getElementById("devis-client")?.focus(), 0);
}

function closeDevisModal() {
  const modal = document.getElementById("devis-modal");
  if (!modal) return;
  modal.classList.add("is-hidden");
  modal.setAttribute("aria-hidden", "true");
  document.body.classList.remove("modal-open");
}

function resetDevisForm(shouldCloseModal = true) {
  const devisForm = document.getElementById("devis-form");
  if (devisForm) devisForm.reset();
  const acompteInput = document.getElementById("devis-acompte");
  if (acompteInput) acompteInput.value = "0";
  devisDraftPayments = [];
  renderPaymentsPreview("devis");
  resetDevisItems();
  editingDevisIndex = null;
  setDevisFormMode(false);
  setNextRefs();
  if (shouldCloseModal) closeDevisModal();
}

function startDevisEdit(index) {
  const devis = db.devis[index];
  if (!devis) return;
  editingDevisIndex = index;
  const clientSelect = document.getElementById("devis-client");
  const refInput = document.getElementById("devis-ref");
  const dateInput = document.getElementById("devis-date");
  const datePrestaInput = document.getElementById("devis-date-presta");
  const datePrestaFinInput = document.getElementById("devis-date-presta-fin");
  const acompteInput = document.getElementById("devis-acompte");

  if (clientSelect) clientSelect.value = String(devis.clientIndex ?? "");
  if (refInput) refInput.value = devis.ref || "";
  if (dateInput) dateInput.value = devis.date || "";
  if (datePrestaInput) datePrestaInput.value = devis.datePresta || "";
  if (datePrestaFinInput) datePrestaFinInput.value = devis.datePrestaFin || "";
  if (acompteInput) acompteInput.value = "0";
  devisDraftPayments = Array.isArray(devis.payments)
    ? devis.payments.map(p => ({ date: p.date || "", amount: Number(p.amount) || 0, note: p.note || "" }))
    : getAcompte(devis) > 0
      ? [{ date: devis.date || getToday(), amount: getAcompte(devis), note: "Acompte" }]
      : [];

  const items = Array.isArray(devis.items) ? devis.items : [];
  if (items.length) {
    devisDraftItems = items.map(it => ({
      desc: (it.desc || "").trim(),
      qty: Number(it.qty) || 0,
      price: Number(it.price) || 0
    }));
  } else if (devis.desc) {
    devisDraftItems = [
      {
        desc: devis.desc,
        qty: 1,
        price: Number(devis.montant || 0)
      }
    ];
  } else {
    devisDraftItems = [];
  }

  renderDevisItemsPreview();
  updateDevisTotal();
  setDevisFormMode(true);
  setView("devis");
  openDevisModal();
}

function setFactureFormMode(isEditing) {
  const submitBtn = document.getElementById("facture-submit");
  const cancelBtn = document.getElementById("cancel-facture-edit");
  const title = document.getElementById("facture-modal-title");
  if (submitBtn) {
    submitBtn.textContent = isEditing ? "Mettre à jour la facture" : "Enregistrer la facture";
  }
  if (cancelBtn) {
    cancelBtn.textContent = isEditing ? "Annuler la modification" : "Fermer";
  }
  if (title) {
    title.textContent = isEditing ? "Modifier la facture" : "Nouvelle facture";
  }
}

function openFactureModal() {
  const modal = document.getElementById("facture-modal");
  if (!modal) return;
  modal.classList.remove("is-hidden");
  modal.setAttribute("aria-hidden", "false");
  document.body.classList.add("modal-open");
  setTimeout(() => document.getElementById("facture-client")?.focus(), 0);
}

function closeFactureModal() {
  const modal = document.getElementById("facture-modal");
  if (!modal) return;
  modal.classList.add("is-hidden");
  modal.setAttribute("aria-hidden", "true");
  if (document.querySelectorAll(".modal-overlay:not(.is-hidden)").length === 0) {
    document.body.classList.remove("modal-open");
  }
}

function resetFactureForm(shouldCloseModal = true) {
  const factureForm = document.getElementById("facture-form");
  if (factureForm) factureForm.reset();
  const acompteInput = document.getElementById("facture-acompte");
  if (acompteInput) acompteInput.value = "0";
  factureDraftPayments = [];
  renderPaymentsPreview("facture");
  resetFactureItems();
  editingFactureIndex = null;
  setFactureFormMode(false);
  setNextRefs();
  if (shouldCloseModal) closeFactureModal();
}

function startFactureEdit(index) {
  const facture = db.factures[index];
  if (!facture) return;
  editingFactureIndex = index;

  const clientSelect = document.getElementById("facture-client");
  const refInput = document.getElementById("facture-ref");
  const dateInput = document.getElementById("facture-date");
  const datePrestaInput = document.getElementById("facture-date-presta");
  const acompteInput = document.getElementById("facture-acompte");

  if (clientSelect) clientSelect.value = String(facture.clientIndex ?? "");
  if (refInput) refInput.value = facture.ref || "";
  if (dateInput) dateInput.value = facture.date || "";
  if (datePrestaInput) datePrestaInput.value = getFactureDatePresta(facture);
  if (acompteInput) acompteInput.value = "0";
  factureDraftPayments = Array.isArray(facture.payments)
    ? facture.payments.map(p => ({ date: p.date || "", amount: Number(p.amount) || 0, note: p.note || "" }))
    : getAcompte(facture) > 0
      ? [{ date: facture.date || getToday(), amount: getAcompte(facture), note: "Acompte" }]
      : [];

  const items = Array.isArray(facture.items) ? facture.items : [];
  if (items.length) {
    factureDraftItems = items.map(it => ({
      desc: (it.desc || "").trim(),
      qty: Number(it.qty) || 0,
      price: Number(it.price) || 0
    }));
  } else if (facture.desc) {
    factureDraftItems = [
      {
        desc: facture.desc,
        qty: 1,
        price: Number(facture.montant || 0)
      }
    ];
  } else {
    factureDraftItems = [];
  }

  renderFactureItemsPreview();
  updateFactureTotal();
  setFactureFormMode(true);
  setView("factures");
  openFactureModal();
}

// ---- RENDU GLOBAL ----
function renderAll() {
  renderClients();
  renderDevis();
  renderFactures();
  renderPlanning();
  renderDashboard();
  renderCompta();
  setNextRefs();
}

// ---- CLIENTS ----
function setClientFormMode(isEditing) {
  const submitBtn = document.getElementById("client-submit");
  const cancelBtn = document.getElementById("cancel-client-edit");
  const title = document.getElementById("client-modal-title");
  if (submitBtn) {
    submitBtn.textContent = isEditing ? "Mettre à jour" : "Ajouter";
  }
  if (cancelBtn) {
    cancelBtn.textContent = isEditing ? "Annuler la modification" : "Fermer";
  }
  if (title) {
    title.textContent = isEditing ? "Modifier le client" : "Nouveau client";
  }
}

function openClientModal() {
  const modal = document.getElementById("client-modal");
  if (!modal) return;
  modal.classList.remove("is-hidden");
  modal.setAttribute("aria-hidden", "false");
  document.body.classList.add("modal-open");
  setTimeout(() => document.getElementById("client-nom")?.focus(), 0);
}

function closeClientModal() {
  const modal = document.getElementById("client-modal");
  if (!modal) return;
  modal.classList.add("is-hidden");
  modal.setAttribute("aria-hidden", "true");
  if (document.querySelectorAll(".modal-overlay:not(.is-hidden)").length === 0) {
    document.body.classList.remove("modal-open");
  }
}

function resetClientForm(shouldCloseModal = true) {
  const clientForm = document.getElementById("client-form");
  if (clientForm) clientForm.reset();
  editingClientIndex = null;
  setClientFormMode(false);
  if (shouldCloseModal) closeClientModal();
}

function startClientEdit(index) {
  const client = db.clients[index];
  if (!client) return;
  editingClientIndex = index;
  document.getElementById("client-nom").value = client.nom || "";
  document.getElementById("client-email").value = client.email || "";
  document.getElementById("client-telephone").value = client.telephone || "";
  document.getElementById("client-adresse").value = client.adresse || "";
  setClientFormMode(true);
  openClientModal();
}

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatMoney(value) {
  return `${(Number(value) || 0).toFixed(2)} EUR`;
}

function getAcompte(item) {
  const montant = Number(item?.montant || 0);
  const payments = Array.isArray(item?.payments) ? item.payments : [];
  const paymentsTotal = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  const acompte = payments.length ? paymentsTotal : Number(item?.acompte || 0);
  if (!Number.isFinite(acompte)) return 0;
  return Math.max(0, Math.min(acompte, montant));
}

function getSolde(item, isPaid = false) {
  if (isPaid) return 0;
  return Math.max(0, Number(item?.montant || 0) - getAcompte(item));
}

function getPaymentBreakdownHtml(item, isPaid = false) {
  const acompte = getAcompte(item);
  const solde = getSolde(item, isPaid);
  const count = Array.isArray(item?.payments) ? item.payments.length : acompte > 0 ? 1 : 0;
  return `
    <div class="invoice-amount-main">${formatMoney(item?.montant)}</div>
        <div class="invoice-payment-lines">
      <span>Verse ${formatMoney(acompte)}${count > 1 ? ` (${count} fois)` : ""}</span>
      <span>Solde ${formatMoney(solde)}</span>
    </div>
  `;
}

function getClientRecords(index) {
  const devis = db.devis
    .map((d, originalIndex) => ({ ...d, originalIndex }))
    .filter(d => Number(d.clientIndex) === index);
  const factures = db.factures
    .map((f, originalIndex) => ({ ...f, originalIndex }))
    .filter(f => Number(f.clientIndex) === index);
  const today = getToday();
  const upcomingDevis = devis
    .filter(d => d.datePresta && d.datePresta >= today && normalizeDevisStatus(d) !== "cancelled")
    .sort((a, b) => getSortDateValue(a) - getSortDateValue(b));
  return { devis, factures, upcomingDevis };
}

function getClientStats(index) {
  const { devis, factures, upcomingDevis } = getClientRecords(index);
  const totalFacture = factures.reduce((sum, f) => sum + (Number(f.montant) || 0), 0);
  const totalPaye = factures.reduce((sum, f) => {
    const paid = normalizeFactureStatus(f) === "payee";
    return sum + (paid ? Number(f.montant) || 0 : getAcompte(f));
  }, 0);
  const totalImpayes = factures.reduce((sum, f) => sum + getSolde(f, normalizeFactureStatus(f) === "payee"), 0);
  const reservations = devis.filter(d => normalizeDevisStatus(d) === "reservation").length;
  const options = devis.filter(d => normalizeDevisStatus(d) === "option").length;
  return { devis, factures, upcomingDevis, totalFacture, totalPaye, totalImpayes, reservations, options };
}

function renderClientMiniList(items, type) {
  if (!items.length) return `<div class="client-detail-empty">Aucun élément.</div>`;
  return `
    <div class="client-detail-list">
      ${items
        .slice(0, 6)
        .map(item => {
          const isFacture = type === "facture";
          const status = isFacture ? normalizeFactureStatus(item) : normalizeDevisStatus(item);
          const meta = isFacture ? getStatusMeta(FACTURE_STATUSES, status) : getStatusMeta(DEVIS_STATUSES, status);
          const isPaid = isFacture && status === "payee";
          const date = isFacture ? getFactureDatePresta(item) || item.date || "-" : getDateRangeLabel(item.datePresta, item.datePrestaFin) || item.date || "-";
          return `
            <div class="client-detail-line">
              <div>
                <strong>${escapeHtml(item.ref || "-")}</strong>
                <span>${escapeHtml(date)} · ${escapeHtml(item.desc || "-")}</span>
              </div>
              <div class="client-detail-line-side">
                <span class="client-detail-status ${meta.className}">${escapeHtml(meta.label)}</span>
                <b>${formatMoney(item.montant)}</b>
                <small>Solde ${formatMoney(getSolde(item, isPaid))}</small>
              </div>
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

function renderClientDetail(index) {
  const client = db.clients[index];
  const content = document.getElementById("client-detail-content");
  const title = document.getElementById("client-detail-title");
  const subtitle = document.getElementById("client-detail-subtitle");
  if (!client || !content) return;
  const stats = getClientStats(index);
  const latestDevis = [...stats.devis].sort((a, b) => getSortDateValue(b) - getSortDateValue(a));
  const latestFactures = [...stats.factures].sort((a, b) => getSortDateValue({ ...b, datePresta: getFactureDatePresta(b) }) - getSortDateValue({ ...a, datePresta: getFactureDatePresta(a) }));

  if (title) title.textContent = client.nom || "Client";
  if (subtitle) subtitle.textContent = `${client.email || "Email non renseigné"} · ${client.telephone || "Téléphone non renseigné"}`;

  content.innerHTML = `
    <div class="client-detail-top">
      <div class="client-detail-contact">
        <span>Coordonnées</span>
        <strong>${escapeHtml(client.nom || "-")}</strong>
        <p>${escapeHtml(client.email || "Email non renseigné")}</p>
        <p>${escapeHtml(client.telephone || "Téléphone non renseigné")}</p>
        <p>${escapeHtml(client.adresse || "Adresse non renseignée")}</p>
      </div>
      <div class="client-detail-kpis">
        <div><span>Facturé</span><strong>${formatMoney(stats.totalFacture)}</strong></div>
        <div><span>Payé</span><strong>${formatMoney(stats.totalPaye)}</strong></div>
        <div class="${stats.totalImpayes > 0 ? "is-alert" : ""}"><span>Impayé</span><strong>${formatMoney(stats.totalImpayes)}</strong></div>
        <div><span>Réservations</span><strong>${stats.reservations}</strong></div>
        <div><span>Options</span><strong>${stats.options}</strong></div>
        <div><span>Factures</span><strong>${stats.factures.length}</strong></div>
      </div>
    </div>
    <div class="client-detail-sections">
      <section>
        <div class="client-detail-section-head">
          <h4>Prochaines prestations</h4>
          <span>${stats.upcomingDevis.length}</span>
        </div>
        ${renderClientMiniList(stats.upcomingDevis, "devis")}
      </section>
      <section>
        <div class="client-detail-section-head">
          <h4>Derniers devis</h4>
          <span>${stats.devis.length}</span>
        </div>
        ${renderClientMiniList(latestDevis, "devis")}
      </section>
      <section>
        <div class="client-detail-section-head">
          <h4>Dernières factures</h4>
          <span>${stats.factures.length}</span>
        </div>
        ${renderClientMiniList(latestFactures, "facture")}
      </section>
    </div>
    <div class="client-detail-actions">
      ${client.email ? `<a href="mailto:${escapeHtml(client.email)}">Envoyer un email</a>` : ""}
      ${client.telephone ? `<a href="tel:${escapeHtml(client.telephone)}">Appeler</a>` : ""}
      <button type="button" class="btn-edit-client-detail btn-secondary" data-index="${index}">Modifier le client</button>
    </div>
  `;

  content.querySelector(".btn-edit-client-detail")?.addEventListener("click", () => {
    closeClientDetailModal();
    startClientEdit(index);
  });
}

function openClientDetailModal(index) {
  const modal = document.getElementById("client-detail-modal");
  if (!modal || !db.clients[index]) return;
  activeClientDetailIndex = index;
  renderClientDetail(index);
  modal.classList.remove("is-hidden");
  modal.setAttribute("aria-hidden", "false");
  document.body.classList.add("modal-open");
}

function closeClientDetailModal() {
  const modal = document.getElementById("client-detail-modal");
  if (!modal) return;
  activeClientDetailIndex = null;
  modal.classList.add("is-hidden");
  modal.setAttribute("aria-hidden", "true");
  if (document.querySelectorAll(".modal-overlay:not(.is-hidden)").length === 0) {
    document.body.classList.remove("modal-open");
  }
}

function setupClientDetailModal() {
  const modal = document.getElementById("client-detail-modal");
  const close = document.getElementById("close-client-detail");
  if (close && !close._listenerAttached) {
    close.addEventListener("click", closeClientDetailModal);
    close._listenerAttached = true;
  }
  if (modal && !modal._listenerAttached) {
    modal.addEventListener("click", e => {
      if (e.target === modal) closeClientDetailModal();
    });
    modal._listenerAttached = true;
  }
}

function renderClients() {
  const grid = document.getElementById("clients-grid");
  const selectDevis = document.getElementById("devis-client");
  const selectFacture = document.getElementById("facture-client");
  const searchInput = document.getElementById("client-search");
  const countEl = document.getElementById("clients-count");

  const query = searchInput ? searchInput.value.trim().toLowerCase() : "";

  if (grid) grid.innerHTML = "";
  if (selectDevis) selectDevis.innerHTML = "<option value=''>Choisir un client</option>";
  if (selectFacture) selectFacture.innerHTML = "<option value=''>Choisir un client</option>";

  let visibleCount = 0;

  db.clients.forEach((c, index) => {
    const optD = document.createElement("option");
    optD.value = index;
    optD.textContent = c.nom;
    if (selectDevis) selectDevis.appendChild(optD);

    const optF = document.createElement("option");
    optF.value = index;
    optF.textContent = c.nom;
    if (selectFacture) selectFacture.appendChild(optF);

    const haystack = [
      c.nom || "",
      c.email || "",
      c.telephone || "",
      c.adresse || ""
    ]
      .join(" ")
      .toLowerCase();

    if (query && !haystack.includes(query)) return;
    visibleCount += 1;
    const stats = getClientStats(index);

    const initials = (c.nom || "?")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0]?.toUpperCase() || "")
      .join("");
    const card = document.createElement("article");
    card.className = "client-card";
    card.innerHTML = `
      <div class="client-card-head">
        <div class="client-avatar">${escapeHtml(initials || "?")}</div>
        <div>
          <h3>${escapeHtml(c.nom || "Client sans nom")}</h3>
          <p>${escapeHtml(c.email || "Email non renseigné")}</p>
        </div>
      </div>
      <div class="client-info-list">
        <div>
          <span>Adresse mail</span>
          <strong>${escapeHtml(c.email || "-")}</strong>
        </div>
        <div>
          <span>Téléphone</span>
          <strong>${escapeHtml(c.telephone || "-")}</strong>
        </div>
        <div>
          <span>Adresse</span>
          <strong>${escapeHtml(c.adresse || "-")}</strong>
        </div>
      </div>
      <div class="client-card-metrics">
        <div><span>Facturé</span><strong>${formatMoney(stats.totalFacture)}</strong></div>
        <div><span>Impayé</span><strong>${formatMoney(stats.totalImpayes)}</strong></div>
        <div><span>À venir</span><strong>${stats.upcomingDevis.length}</strong></div>
      </div>
      <div class="client-card-actions">
        <button data-index="${index}" class="btn-view-client">Fiche</button>
        ${c.email ? `<a href="mailto:${escapeHtml(c.email)}">Email</a>` : ""}
        ${c.telephone ? `<a href="tel:${escapeHtml(c.telephone)}">Appeler</a>` : ""}
        <button data-index="${index}" class="btn-edit-client btn-secondary">Modifier</button>
        <button data-index="${index}" class="btn-suppr-client btn-danger">Suppr</button>
      </div>
    `;
    if (grid) grid.appendChild(card);
  });

  if (countEl) countEl.textContent = String(visibleCount);
  if (grid && visibleCount === 0) {
    grid.innerHTML = `<div class="empty-state">Aucun client trouvé.</div>`;
  }

  document.querySelectorAll(".btn-suppr-client").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      db.clients.splice(i, 1);
      saveDb();
      renderAll();
    });
  });

  document.querySelectorAll(".btn-edit-client").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      startClientEdit(i);
    });
  });

  document.querySelectorAll(".btn-view-client").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      openClientDetailModal(i);
    });
  });

  if (searchInput && !searchInput._listenerAttached) {
    searchInput.addEventListener("input", renderClients);
    searchInput._listenerAttached = true;
  }
}

function setupForms() {
  // Ajout client
  const clientForm = document.getElementById("client-form");
  const cancelClientEditBtn = document.getElementById("cancel-client-edit");
  const openClientModalBtn = document.getElementById("open-client-modal");
  const closeClientModalBtn = document.getElementById("close-client-modal");
  const clientModal = document.getElementById("client-modal");
  setClientFormMode(false);

  if (openClientModalBtn) {
    openClientModalBtn.addEventListener("click", () => {
      resetClientForm(false);
      openClientModal();
    });
  }

  if (closeClientModalBtn) {
    closeClientModalBtn.addEventListener("click", () => resetClientForm(true));
  }

  if (clientModal) {
    clientModal.addEventListener("click", e => {
      if (e.target === clientModal) {
        resetClientForm(true);
      }
    });
  }

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && clientModal && !clientModal.classList.contains("is-hidden")) {
      resetClientForm(true);
    }
  });

  if (cancelClientEditBtn) {
    cancelClientEditBtn.addEventListener("click", () => resetClientForm(true));
  }
  clientForm.addEventListener("submit", e => {
    e.preventDefault();
    const nom = document.getElementById("client-nom").value.trim();
    const email = document.getElementById("client-email").value.trim();
    const telephone = document.getElementById("client-telephone").value.trim();
    const adresse = document.getElementById("client-adresse").value.trim();

    if (!nom) return;

    const payload = { nom, email, telephone, adresse };
    if (editingClientIndex !== null && db.clients[editingClientIndex]) {
      db.clients[editingClientIndex] = payload;
    } else {
      db.clients.push(payload);
    }
    saveDb();
    resetClientForm(true);
    renderAll();
  });

  // Ajout devis
  const devisForm = document.getElementById("devis-form");
  const addDevisItemBtn = document.getElementById("add-devis-item");
  const itemDescInput = document.getElementById("devis-item-desc");
  const itemQtyInput = document.getElementById("devis-item-qty");
  const itemPriceInput = document.getElementById("devis-item-price");
  const cancelDevisEditBtn = document.getElementById("cancel-devis-edit");
  const openDevisModalBtn = document.getElementById("open-devis-modal");
  const closeDevisModalBtn = document.getElementById("close-devis-modal");
  const devisModal = document.getElementById("devis-modal");
  const devisAcompteInput = document.getElementById("devis-acompte");
  const addDevisPaymentBtn = document.getElementById("add-devis-payment");

  if (openDevisModalBtn) {
    openDevisModalBtn.addEventListener("click", () => {
      resetDevisForm(false);
      openDevisModal();
    });
  }

  if (closeDevisModalBtn) {
    closeDevisModalBtn.addEventListener("click", () => {
      resetDevisForm(true);
    });
  }

  if (devisModal) {
    devisModal.addEventListener("click", e => {
      if (e.target === devisModal) {
        resetDevisForm(true);
      }
    });
  }

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && devisModal && !devisModal.classList.contains("is-hidden")) {
      resetDevisForm(true);
    }
  });

  if (addDevisItemBtn) {
    addDevisItemBtn.addEventListener("click", () => {
      const desc = (itemDescInput?.value || "").trim();
      const qty = parseFloat(itemQtyInput?.value || "0");
      const price = parseFloat(itemPriceInput?.value || "0");
      if (!desc || !qty || qty <= 0 || Number.isNaN(price)) {
        alert("Renseigne la désignation, la quantité et le prix unitaire.");
        return;
      }
      devisDraftItems.push({ desc, qty, price });
      if (itemDescInput) itemDescInput.value = "";
      if (itemQtyInput) itemQtyInput.value = "1";
      if (itemPriceInput) itemPriceInput.value = "";
      renderDevisItemsPreview();
      updateDevisTotal();
    });
  }

  renderDevisItemsPreview();
  updateDevisTotal();
  setDevisFormMode(false);
  if (devisAcompteInput && !devisAcompteInput._listenerAttached) {
    devisAcompteInput.addEventListener("input", updateDevisTotal);
    devisAcompteInput._listenerAttached = true;
  }
  if (addDevisPaymentBtn && !addDevisPaymentBtn._listenerAttached) {
    addDevisPaymentBtn.addEventListener("click", () => addDraftPayment("devis"));
    addDevisPaymentBtn._listenerAttached = true;
  }

  if (cancelDevisEditBtn) {
    cancelDevisEditBtn.addEventListener("click", () => {
      resetDevisForm(true);
    });
  }

  devisForm.addEventListener("submit", e => {
    e.preventDefault();
    const clientIndex = document.getElementById("devis-client").value;
    const refInput = document.getElementById("devis-ref");
    let ref = normalizeRef(refInput.value);
    if (!ref) {
      ref = generateRef("DEV", db.devis);
    }
    refInput.value = ref;
    const dateInput = document.getElementById("devis-date");
    let date = dateInput.value;
    if (!date) {
      date = getToday();
      dateInput.value = date;
    }
    const datePresta = document.getElementById("devis-date-presta").value;
    const datePrestaFin = document.getElementById("devis-date-presta-fin")?.value || "";
    if (!datePresta && datePrestaFin) {
      alert("Renseigne d'abord la date de début de prestation.");
      return;
    }
    if (datePresta && datePrestaFin && datePrestaFin < datePresta) {
      alert("La date de fin de prestation doit être après la date de début.");
      return;
    }
    if (clientIndex === "" || !ref || !date) return;
    if (!validateUniqueRef(db.devis, ref, "Le devis", editingDevisIndex)) return;
    if (!devisDraftItems.length) {
      alert("Ajoute au moins une ligne au devis.");
      return;
    }
    const invalidLine = devisDraftItems.find(
      it => !it.desc || !(Number(it.qty) > 0) || Number.isNaN(Number(it.price))
    );
    if (invalidLine) {
      alert("Chaque ligne doit avoir une désignation, une quantité > 0 et un prix unitaire.");
      return;
    }

    const montant = devisDraftItems.reduce((s, it) => s + it.qty * it.price, 0);
    const payments = collectDraftPayments("devis");
    const acompte = Math.max(0, Math.min(payments.reduce((sum, p) => sum + p.amount, 0), montant));
    const desc = devisDraftItems.map(it => it.desc).join(", ");

    const payload = {
      clientIndex: parseInt(clientIndex, 10),
      ref,
      date,
      desc,
      datePresta: datePresta || "",
      datePrestaFin: datePrestaFin || "",
      montant,
      acompte,
      solde: Math.max(0, montant - acompte),
      payments,
      items: devisDraftItems.map(it => ({
        desc: it.desc,
        qty: it.qty,
        price: it.price
      }))
    };

    const isEditing = editingDevisIndex !== null && db.devis[editingDevisIndex];
    if (isEditing) {
      const current = db.devis[editingDevisIndex];
      db.devis[editingDevisIndex] = {
        ...current,
        ...payload,
        optionValidee: current?.optionValidee || false,
        statut: normalizeDevisStatus(current)
      };
    } else {
      db.devis.push({
        ...payload,
        optionValidee: false,
        statut: "option"
      });
    }
    saveDb();
    resetDevisForm();
    renderAll();
  });

  // Ajout facture
  const factureForm = document.getElementById("facture-form");
  const addFactureItemBtn = document.getElementById("add-facture-item");
  const factureItemDescInput = document.getElementById("facture-item-desc");
  const factureItemQtyInput = document.getElementById("facture-item-qty");
  const factureItemPriceInput = document.getElementById("facture-item-price");
  const openFactureModalBtn = document.getElementById("open-facture-modal");
  const closeFactureModalBtn = document.getElementById("close-facture-modal");
  const factureModal = document.getElementById("facture-modal");
  const factureAcompteInput = document.getElementById("facture-acompte");
  const addFacturePaymentBtn = document.getElementById("add-facture-payment");

  if (openFactureModalBtn) {
    openFactureModalBtn.addEventListener("click", () => {
      resetFactureForm(false);
      openFactureModal();
    });
  }

  if (closeFactureModalBtn) {
    closeFactureModalBtn.addEventListener("click", () => {
      resetFactureForm(true);
    });
  }

  if (factureModal) {
    factureModal.addEventListener("click", e => {
      if (e.target === factureModal) {
        resetFactureForm(true);
      }
    });
  }

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && factureModal && !factureModal.classList.contains("is-hidden")) {
      resetFactureForm(true);
    }
  });

  if (addFactureItemBtn) {
    addFactureItemBtn.addEventListener("click", () => {
      const desc = (factureItemDescInput?.value || "").trim();
      const qty = parseFloat(factureItemQtyInput?.value || "0");
      const price = parseFloat(factureItemPriceInput?.value || "0");
      if (!desc || !qty || qty <= 0 || Number.isNaN(price)) {
        alert("Renseigne la désignation, la quantité et le prix unitaire.");
        return;
      }
      factureDraftItems.push({ desc, qty, price });
      if (factureItemDescInput) factureItemDescInput.value = "";
      if (factureItemQtyInput) factureItemQtyInput.value = "1";
      if (factureItemPriceInput) factureItemPriceInput.value = "";
      renderFactureItemsPreview();
      updateFactureTotal();
    });
  }

  renderFactureItemsPreview();
  updateFactureTotal();
  setFactureFormMode(false);
  if (factureAcompteInput && !factureAcompteInput._listenerAttached) {
    factureAcompteInput.addEventListener("input", updateFactureTotal);
    factureAcompteInput._listenerAttached = true;
  }
  if (addFacturePaymentBtn && !addFacturePaymentBtn._listenerAttached) {
    addFacturePaymentBtn.addEventListener("click", () => addDraftPayment("facture"));
    addFacturePaymentBtn._listenerAttached = true;
  }

  factureForm.addEventListener("submit", e => {
    e.preventDefault();
    const clientIndex = document.getElementById("facture-client").value;
    const refInput = document.getElementById("facture-ref");
    let ref = normalizeRef(refInput.value);
    if (!ref) {
      ref = generateRef("FAC", db.factures);
    }
    refInput.value = ref;
    const dateInput = document.getElementById("facture-date");
    let date = dateInput.value;
    if (!date) {
      date = getToday();
      dateInput.value = date;
    }
    const datePresta = document.getElementById("facture-date-presta")?.value || "";

    if (clientIndex === "" || !ref || !date) return;
    if (!factureDraftItems.length) {
      alert("Ajoute au moins une ligne à la facture.");
      return;
    }

    const montant = factureDraftItems.reduce((s, it) => s + it.qty * it.price, 0);
    const payments = collectDraftPayments("facture");
    const acompte = Math.max(0, Math.min(payments.reduce((sum, p) => sum + p.amount, 0), montant));
    const desc = factureDraftItems.map(it => it.desc).filter(Boolean).join(" / ");
    const payload = {
      clientIndex: parseInt(clientIndex, 10),
      ref,
      date,
      datePresta,
      desc,
      montant,
      acompte,
      solde: Math.max(0, montant - acompte),
      payments,
      items: factureDraftItems.map(it => ({
        desc: it.desc,
        qty: it.qty,
        price: it.price
      }))
    };

    const isEditing = editingFactureIndex !== null && db.factures[editingFactureIndex];
    if (!validateUniqueRef(db.factures, ref, "La facture", isEditing ? editingFactureIndex : null)) return;
    if (isEditing) {
      db.factures[editingFactureIndex] = {
        ...db.factures[editingFactureIndex],
        ...payload
      };
    } else {
      db.factures.push({
        ...payload,
        payee: false,
        statut: "a_envoyer"
      });
    }
    saveDb();
    resetFactureForm();
    renderAll();
  });

  const cancelFactureEditBtn = document.getElementById("cancel-facture-edit");
  if (cancelFactureEditBtn) {
    cancelFactureEditBtn.addEventListener("click", () => resetFactureForm(true));
  }

  // Ajout prestation
  const prestationForm = document.getElementById("prestation-form");
  prestationForm.addEventListener("submit", e => {
    e.preventDefault();
    const date = document.getElementById("prestation-date").value;
    const intitule = document.getElementById("prestation-intitule").value.trim();
    const client = document.getElementById("prestation-client").value.trim();
    const type = document.getElementById("prestation-type")?.value || "prestation";
    const notes = document.getElementById("prestation-notes").value.trim();

    if (!date || !intitule) return;

    db.prestations.push({ date, intitule, client, notes, type });
    saveDb();
    prestationForm.reset();
    calendarState.anchor = date;
    renderAll();
  });
}

// ---- DEVIS ----
function renderDevis() {
  const tbody = document.getElementById("devis-table-body");
  const searchInput = document.getElementById("devis-search");
  const query = searchInput ? searchInput.value.trim().toLowerCase() : "";
  if (!tbody) return;

  setupStatusFilters("devis-status-filters", "data-devis-status", devisStatusFilter, value => {
    devisStatusFilter = value || "all";
    renderDevis();
  });
  setupTableSortButtons("devis", renderDevis);
  updateTableSortButtons("devis");
  tbody.innerHTML = "";

  const visibleDevis = db.devis
    .map((d, index) => ({ d, index }))
    .filter(({ d }) => {
      const client = db.clients[d.clientIndex]?.nom || "Client supprime";
      const status = normalizeDevisStatus(d);
      if (devisStatusFilter !== "all" && status !== devisStatusFilter) return false;
      const haystack = [
        d.ref || "",
        client || "",
        d.date || "",
        d.datePresta || "",
        d.datePrestaFin || "",
        d.desc || "",
        getStatusMeta(DEVIS_STATUSES, status).label
      ]
        .join(" ")
        .toLowerCase();
      return !query || haystack.includes(query);
    });

  sortTableItemsByMonth(visibleDevis, "devis");

  updateDevisSummary(visibleDevis);

  if (searchInput && !searchInput._listenerAttached) {
    searchInput.addEventListener("input", renderDevis);
    searchInput._listenerAttached = true;
  }

  if (!visibleDevis.length) {
    addEmptyTableRow(tbody, 6, "Aucun devis ne correspond aux filtres.");
    return;
  }

  let currentMonthKey = null;
  visibleDevis.forEach(({ d, index }) => {
    const monthKey = getPrestationMonthKey(d);
    if (monthKey !== currentMonthKey) {
      const monthItems = visibleDevis.filter(item => getPrestationMonthKey(item.d) === monthKey);
      const monthTotal = monthItems.reduce((sum, item) => sum + (Number(item.d.montant) || 0), 0);
      addMonthGroupRow(tbody, getPrestationMonthLabel(monthKey), 6, monthItems.length, monthTotal);
      currentMonthKey = monthKey;
    }
    const client = db.clients[d.clientIndex]?.nom || "Client supprime";
    const clientEmail = db.clients[d.clientIndex]?.email || "";
    const prestationLabel = getDateRangeLabel(d.datePresta, d.datePrestaFin);
    const status = normalizeDevisStatus(d);
    const statusMeta = getStatusMeta(DEVIS_STATUSES, status);
    const statusOptions = DEVIS_STATUSES.map(item =>
      `<option value="${item.value}"${item.value === status ? " selected" : ""}>${item.label}</option>`
    ).join("");

    const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>
          <div class="invoice-ref">${d.ref}</div>
          <div class="invoice-desc">${d.desc || "-"}</div>
        </td>
        <td>
          <div class="invoice-client">${client}</div>
          <div class="client-email">${clientEmail || "Email non renseigné"}</div>
        </td>
        <td>
          <div class="invoice-date"><span>Devis</span>${d.date || "-"}</div>
          <div class="invoice-date"><span>Prestation</span>${prestationLabel || "-"}</div>
        </td>
        <td class="invoice-amount">${getPaymentBreakdownHtml(d)}</td>
        <td>
          <label class="status-select-wrap devis-status ${statusMeta.className}">
            <select class="select-devis-status" data-index="${index}">
              ${statusOptions}
            </select>
          </label>
        </td>
        <td>
          <div class="row-actions">
            <button data-index="${index}" class="btn-dev-fac"${status === "transformed" || status === "cancelled" ? " disabled" : ""}>Facturer</button>
            <button data-index="${index}" class="btn-edit-devis btn-secondary">Modifier</button>
            <button data-index="${index}" class="btn-view-devis">Voir</button>
            <button data-index="${index}" class="btn-send-devis btn-secondary"${clientEmail ? "" : " disabled"}>Envoyer</button>
            <button data-index="${index}" class="btn-suppr-devis btn-danger">Suppr</button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

  // Transformer en facture
  document.querySelectorAll(".btn-dev-fac").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      const devis = db.devis[i];
      const factureRef = generateRef("FAC", db.factures);
      db.factures.push({
        clientIndex: devis.clientIndex,
        ref: factureRef,
        date: devis.date,
        datePresta: devis.datePresta || "",
        datePrestaFin: devis.datePrestaFin || "",
        desc: devis.desc,
        montant: devis.montant,
        acompte: getAcompte(devis),
        solde: getSolde(devis),
        payments: Array.isArray(devis.payments) ? devis.payments : [],
        items: devis.items || [],
        sourceDevisRef: devis.ref || "",
        payee: false,
        statut: "a_envoyer"
      });
      db.devis[i].statut = "transformed";
      db.devis[i].optionValidee = true;
      saveDb();
      renderAll();
    });
  });

  document.querySelectorAll(".select-devis-status").forEach(select => {
    select.addEventListener("change", () => {
      const i = parseInt(select.getAttribute("data-index"), 10);
      const status = select.value;
      if (!db.devis[i]) return;
      db.devis[i].statut = status;
      db.devis[i].optionValidee = status === "reservation" || status === "transformed";
      saveDb();
      renderAll();
    });
  });

  // Modifier devis
  document.querySelectorAll(".btn-edit-devis").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      startDevisEdit(i);
    });
  });

  // Ouvrir le modele de devis avec les donnees dans l'URL
  document.querySelectorAll(".btn-view-devis").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      const devis = db.devis[i];
      const client = db.clients[devis.clientIndex] || {};

      const params = new URLSearchParams({
        ref: devis.ref || "",
        date: devis.date || "",
        desc: devis.desc || "",
        datePresta: devis.datePresta || "",
        datePrestaFin: devis.datePrestaFin || "",
        montant: String(devis.montant || 0),
        acompte: String(getAcompte(devis)),
        solde: String(getSolde(devis)),
        payments: JSON.stringify(devis.payments || []),
        clientNom: client.nom || "",
        clientTel: client.telephone || "",
        clientAdresse: client.adresse || "",
        items: JSON.stringify(devis.items || [])
      });

      window.open(`devis_modele.html?${params.toString()}`, "_blank");
    });
  });

  // Envoyer le devis par email (via backend)
  document.querySelectorAll(".btn-send-devis").forEach(btn => {
    btn.addEventListener("click", async () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      const devis = db.devis[i];
      const client = db.clients[devis.clientIndex] || {};
      const email = client.email;
      if (!email) {
        alert("Aucune adresse email pour ce client.");
        return;
      }
      if (!SEND_DEVIS_ENDPOINT) {
        alert("Aucun endpoint configuré pour l'envoi des devis. Renseigne SEND_DEVIS_ENDPOINT.");
        return;
      }

      const originalText = btn.textContent;
      btn.disabled = true;
      btn.textContent = "Envoi...";
      try {
        const res = await fetch(SEND_DEVIS_ENDPOINT, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ref: devis.ref,
            date: devis.date,
            desc: devis.desc,
            datePresta: devis.datePresta,
            datePrestaFin: devis.datePrestaFin,
            montant: devis.montant,
            acompte: getAcompte(devis),
            solde: getSolde(devis),
            payments: devis.payments || [],
            items: devis.items || [],
            client: {
              nom: client.nom || "",
              email: client.email || "",
              telephone: client.telephone || "",
              adresse: client.adresse || ""
            }
          })
        });
        if (!res.ok) {
          const txt = await res.text();
          throw new Error(txt || "Erreur serveur");
        }
        alert("Devis envoyé par email.");
      } catch (err) {
        console.error(err);
        alert(`Échec de l'envoi du devis : ${err.message || err}`);
      } finally {
        btn.disabled = false;
        btn.textContent = originalText;
      }
    });
  });

  // Supprimer un devis avec confirmation par code
  document.querySelectorAll(".btn-suppr-devis").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      const devis = db.devis[i];
      const code = prompt(`Tape "SUPPR" pour supprimer le devis ${devis.ref}`);
      if (code !== "SUPPR") return;
      db.devis.splice(i, 1);
      saveDb();
      renderAll();
    });
  });

  if (searchInput && !searchInput._listenerAttached) {
    searchInput.addEventListener("input", renderDevis);
    searchInput._listenerAttached = true;
  }
}

// ---- FACTURES ----
function renderFactures() {
  const tbody = document.getElementById("factures-table-body");
  const info = document.getElementById("factures-filter-info");
  const searchInput = document.getElementById("facture-search");
  const query = searchInput ? searchInput.value.trim().toLowerCase() : "";
  backfillFactureDatePrestas();
  setupStatusFilters("facture-status-filters", "data-facture-status", factureStatusFilter, value => {
    factureStatusFilter = value || "all";
    renderFactures();
  });
  setupTableSortButtons("factures", renderFactures);
  updateTableSortButtons("factures");
  tbody.innerHTML = "";

  if (info) info.innerHTML = "";

  const visibleFactures = db.factures
    .map((f, index) => ({ f, index }))
    .filter(({ f }) => {
      if (filterFacturesByMonth && f.date) {
        const d = new Date(f.date + "T00:00:00");
        if (
          d.getFullYear() !== filterFacturesByMonth.year ||
          d.getMonth() !== filterFacturesByMonth.month
        ) {
          return false;
        }
      } else if (filterFacturesByMonth && !f.date) {
        return false;
      }

      const client = db.clients[f.clientIndex]?.nom || "Client supprime";
      const datePresta = getFactureDatePresta(f);
      const status = normalizeFactureStatus(f);
      if (factureStatusFilter !== "all" && status !== factureStatusFilter) return false;
      const haystack = [
        f.ref || "",
        client || "",
        f.date || "",
        datePresta,
        f.desc || "",
        getStatusMeta(FACTURE_STATUSES, status).label,
        f.payee ? "payee" : "non payee"
      ]
        .join(" ")
        .toLowerCase();
      return !query || haystack.includes(query);
    });

  sortTableItemsByMonth(visibleFactures, "factures");

  updateFacturesSummary(visibleFactures);

  if (searchInput && !searchInput._listenerAttached) {
    searchInput.addEventListener("input", renderFactures);
    searchInput._listenerAttached = true;
  }
  renderFacturesFilterInfo(info);

  if (!visibleFactures.length) {
    addEmptyTableRow(tbody, 6, "Aucune facture ne correspond aux filtres.");
    return;
  }

  let currentMonthKey = null;
  visibleFactures.forEach(({ f, index }) => {
    const datePresta = getFactureDatePresta(f);
    const monthKey = getPrestationMonthKey({ ...f, datePresta });
    if (monthKey !== currentMonthKey) {
      const monthItems = visibleFactures.filter(item =>
        getPrestationMonthKey({ ...item.f, datePresta: getFactureDatePresta(item.f) }) === monthKey
      );
      const monthTotal = monthItems.reduce((sum, item) => sum + (Number(item.f.montant) || 0), 0);
      addMonthGroupRow(tbody, getPrestationMonthLabel(monthKey), 6, monthItems.length, monthTotal);
      currentMonthKey = monthKey;
    }

    const client = db.clients[f.clientIndex]?.nom || "Client supprime";
    const status = normalizeFactureStatus(f);
    const statusMeta = getStatusMeta(FACTURE_STATUSES, status);
    const statusOptions = FACTURE_STATUSES.map(item =>
      `<option value="${item.value}"${item.value === status ? " selected" : ""}>${item.label}</option>`
    ).join("");
    const tr = document.createElement("tr");
    if (status === "payee") {
      tr.classList.add("row-paid");
    } else if (status === "en_retard") {
      tr.classList.add("row-late");
    } else {
      tr.classList.add("row-unpaid");
    }
    tr.innerHTML = `
      <td>
        <div class="invoice-ref">${f.ref}</div>
        <div class="invoice-desc">${f.desc || "-"}</div>
      </td>
      <td>
        <div class="invoice-client">${client}</div>
      </td>
      <td>
        <div class="invoice-date"><span>Facture</span>${f.date || "-"}</div>
        <div class="invoice-date"><span>Prestation</span>${datePresta || "-"}</div>
      </td>
      <td class="invoice-amount">${getPaymentBreakdownHtml(f, status === "payee")}</td>
      <td>
        <label class="status-select-wrap facture-status ${statusMeta.className}">
          <select class="select-facture-status" data-index="${index}">
            ${statusOptions}
          </select>
        </label>
      </td>
      <td>
        <div class="row-actions">
          <button class="btn-view-facture" data-index="${index}">Voir</button>
          <button class="btn-edit-facture btn-secondary" data-index="${index}">Modifier</button>
          <button class="btn-suppr-facture btn-danger" data-index="${index}">Suppr</button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  document.querySelectorAll(".select-facture-status").forEach(select => {
    select.addEventListener("change", () => {
      const i = parseInt(select.getAttribute("data-index"), 10);
      if (!db.factures[i]) return;
      db.factures[i].statut = select.value;
      db.factures[i].payee = select.value === "payee";
      db.factures[i].solde = getSolde(db.factures[i], db.factures[i].payee);
      saveDb();
      renderAll();
    });
  });

  document.querySelectorAll(".btn-suppr-facture").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      const facture = db.factures[i];
      const code = prompt(`Tape "SUPPR" pour supprimer la facture ${facture.ref}`);
      if (code !== "SUPPR") return;
      db.factures.splice(i, 1);
      saveDb();
      renderAll();
    });
  });

  document.querySelectorAll(".btn-edit-facture").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      startFactureEdit(i);
    });
  });

  document.querySelectorAll(".btn-view-facture").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.getAttribute("data-index"), 10);
      const facture = db.factures[i];
      const client = db.clients[facture.clientIndex] || {};
      const datePresta = getFactureDatePresta(facture);
      const datePrestaFin = getFactureDatePrestaFin(facture);

      const params = new URLSearchParams({
        ref: facture.ref || "",
        date: facture.date || "",
        desc: facture.desc || "",
        montant: String(facture.montant || 0),
        acompte: String(getAcompte(facture)),
        solde: String(getSolde(facture, normalizeFactureStatus(facture) === "payee")),
        payments: JSON.stringify(facture.payments || []),
        clientNom: client.nom || "",
        clientTel: client.telephone || "",
        clientAdresse: client.adresse || "",
        payee: facture.payee ? "1" : "0",
        datePresta,
        datePrestaFin,
        items: JSON.stringify(facture.items || [])
      });

      window.open(`facture_modele.html?${params.toString()}`, "_blank");
    });
  });

  if (searchInput && !searchInput._listenerAttached) {
    searchInput.addEventListener("input", renderFactures);
    searchInput._listenerAttached = true;
  }

  renderFacturesFilterInfo(info);
}

// ---- PLANNING ----
function renderPlanning() {
  if (!calendarState.anchor) calendarState.anchor = getToday();
  const container = document.getElementById("calendar-container");
  const list = document.getElementById("planning-list");
  const label = document.getElementById("cal-label");
  if (!container) return;

  const anchorDate = new Date(calendarState.anchor + "T00:00:00");
  if (Number.isNaN(anchorDate.getTime())) return;

  const mode = calendarState.mode || "month";
  const prestationEvents = db.prestations.map((p, idx) => ({
    ...p,
    _idx: idx,
    source: "prestation",
    type: p.type || "prestation"
  }));
  const devisEvents = db.devis
    .flatMap((d, idx) => {
      if (!d.datePresta) return null;
      const status = normalizeDevisStatus(d);
      if (status === "cancelled") return null;
      const client = db.clients[d.clientIndex]?.nom || "Client supprimé";
      const days = getDateRangeDays(d.datePresta, d.datePrestaFin);
      const dateLabel = getDateRangeLabel(d.datePresta, d.datePrestaFin);
      const isValidated = status === "reservation" || status === "transformed";
      return days.map(date => ({
        date,
        intitule: isValidated ? `VALIDÉ - ${d.ref}` : `OPTION - ${d.ref}`,
        client,
        notes: `${dateLabel}${d.desc ? " - " + d.desc : ""}`,
        _idx: idx,
        source: "devis",
        type: isValidated ? "option-validee" : "option"
      }));
    })
    .filter(Boolean);
  const events = [...prestationEvents, ...devisEvents];

  function validateDevisOption(index) {
    const devis = db.devis[index];
    if (!devis || devis.optionValidee || normalizeDevisStatus(devis) === "cancelled") return;
    openOptionConfirmModal(index);
  }

  function renderEventsList(evts) {
    if (!list) return;
    list.innerHTML = "";
    if (!evts.length) {
      list.innerHTML = "<li>Aucun événement.</li>";
      return;
    }
    evts
      .sort((a, b) => a.date.localeCompare(b.date))
      .forEach(p => {
        const intitule = p.intitule || p["intitule"] || "";
        const notes = p.notes || p["notes"] || "";
        const gcal = getGCalRange(p.date);
        const gcalUrl = gcal
          ? `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(
              intitule
            )}&dates=${gcal.start}/${gcal.end}&details=${encodeURIComponent(
              `${p.client ? "Client: " + p.client + " | " : ""}${notes ? "Notes: " + notes : ""}`
            )}`
          : "";
        const li = document.createElement("li");
        const action =
          p.source === "devis" &&
          !db.devis[p._idx]?.optionValidee &&
          normalizeDevisStatus(db.devis[p._idx]) !== "cancelled"
            ? `<button type="button" class="btn-validate-option" data-index="${p._idx}">Valider l'option</button>`
            : "";
        li.innerHTML = `
          <span>${p.date} - ${intitule}${p.client ? " (" + p.client + ")" : ""}${
          notes ? " - " + notes : ""
        }</span>
          <span class="planning-actions">
            ${gcalUrl ? `<a class="gcal-link" href="${gcalUrl}" target="_blank" rel="noopener">Google Calendar</a>` : ""}
            ${action}
            ${
              p.source === "prestation"
                ? `<button type="button" class="btn-suppr-presta" data-index="${p._idx}">Suppr</button>`
                : ""
            }
          </span>
        `;
        list.appendChild(li);
      });

    document.querySelectorAll(".btn-suppr-presta").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = parseInt(btn.getAttribute("data-index"), 10);
        if (Number.isNaN(i)) return;
        db.prestations.splice(i, 1);
        saveDb();
        renderPlanning();
      });
    });

    document.querySelectorAll(".btn-validate-option").forEach(btn => {
      btn.addEventListener("click", () => {
        const i = parseInt(btn.getAttribute("data-index"), 10);
        validateDevisOption(i);
      });
    });

  }

  if (mode === "month") {
    const year = anchorDate.getFullYear();
    const month = anchorDate.getMonth();
    const first = new Date(year, month, 1);
    const startDay = first.getDay() === 0 ? 6 : first.getDay() - 1; // Monday=0
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    const header = document.createElement("div");
    header.className = "calendar-header";
    ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim"].forEach(d => {
      const c = document.createElement("div");
      c.textContent = d;
      header.appendChild(c);
    });

    const grid = document.createElement("div");
    grid.className = "calendar-grid";
    const daysTotal = startDay + daysInMonth;
    const cells = Math.ceil(daysTotal / 7) * 7;
    for (let i = 0; i < cells; i++) {
      const dayNum = i - startDay + 1;
      const cell = document.createElement("div");
      cell.className = "calendar-day";
      if (dayNum > 0 && dayNum <= daysInMonth) {
        const dateStr = `${year}-${String(month + 1).padStart(2, "0")}-${String(dayNum).padStart(2, "0")}`;
        cell.dataset.date = dateStr;
        const num = document.createElement("div");
        num.className = "day-number";
        num.textContent = dayNum;
        cell.appendChild(num);
        const evts = events.filter(e => e.date === dateStr);
        const evtsBox = document.createElement("div");
        evtsBox.className = "events";
        evts.forEach(e => {
          const pill = document.createElement("div");
          pill.className = `event-pill type-${e.type || "prestation"}`;
          pill.textContent = e.intitule || "";
          if (
            e.source === "devis" &&
            !db.devis[e._idx]?.optionValidee &&
            normalizeDevisStatus(db.devis[e._idx]) !== "cancelled"
          ) {
            pill.title = "Cliquer pour valider l'option";
            pill.addEventListener("click", evt => {
              evt.stopPropagation();
              validateDevisOption(e._idx);
            });
          }
          evtsBox.appendChild(pill);
        });
        cell.appendChild(evtsBox);
        cell.addEventListener("click", () => {
          const dateInput = document.getElementById("prestation-date");
          if (dateInput) dateInput.value = dateStr;
          calendarState.anchor = dateStr;
          calendarState.mode = "day";
          renderPlanning();
        });
      } else {
        cell.classList.add("empty");
      }
      grid.appendChild(cell);
    }
    container.innerHTML = "";
    container.appendChild(header);
    container.appendChild(grid);
    if (label) label.textContent = `${MONTHS[month]} ${year}`;
    renderEventsList(events.filter(e => {
      const d = new Date(e.date + "T00:00:00");
      return d.getFullYear() === year && d.getMonth() === month;
    }));
  } else if (mode === "week") {
    const day = anchorDate.getDay() === 0 ? 7 : anchorDate.getDay();
    const monday = new Date(anchorDate);
    monday.setDate(anchorDate.getDate() - (day - 1));
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      return d;
    });
    const wrapper = document.createElement("div");
    wrapper.className = "calendar-grid";
    days.forEach(d => {
      const dateStr = formatDateLocal(d);
      const cell = document.createElement("div");
      cell.className = "calendar-day";
      cell.dataset.date = dateStr;
      cell.innerHTML = `<div class="day-number">${dateStr}</div>`;
      const evts = events.filter(e => e.date === dateStr);
      const evtsBox = document.createElement("div");
      evtsBox.className = "events";
      evts.forEach(e => {
        const pill = document.createElement("div");
        pill.className = `event-pill type-${e.type || "prestation"}`;
        pill.textContent = e.intitule || "";
        if (
          e.source === "devis" &&
          !db.devis[e._idx]?.optionValidee &&
          normalizeDevisStatus(db.devis[e._idx]) !== "cancelled"
        ) {
          pill.title = "Cliquer pour valider l'option";
          pill.addEventListener("click", evt => {
            evt.stopPropagation();
            validateDevisOption(e._idx);
          });
        }
        evtsBox.appendChild(pill);
      });
      cell.appendChild(evtsBox);
      cell.addEventListener("click", () => {
        const dateInput = document.getElementById("prestation-date");
        if (dateInput) dateInput.value = dateStr;
        calendarState.anchor = dateStr;
        calendarState.mode = "day";
        renderPlanning();
      });
      wrapper.appendChild(cell);
    });
    container.innerHTML = "";
    container.appendChild(wrapper);
    if (label) {
      const end = days[6];
      label.textContent = `Semaine du ${formatDateLocal(monday)} au ${formatDateLocal(end)}`;
    }
    renderEventsList(events.filter(e => days.some(d => formatDateLocal(d) === e.date)));
  } else {
    const dateStr = calendarState.anchor;
    const evts = events.filter(e => e.date === dateStr);
    container.innerHTML = "";
    const dayBox = document.createElement("div");
    dayBox.className = "calendar-day";
    dayBox.innerHTML = `<div class="day-number">${dateStr}</div>`;
    const evtsBox = document.createElement("div");
    evtsBox.className = "events";
    evts.forEach(e => {
      const pill = document.createElement("div");
      pill.className = `event-pill type-${e.type || "prestation"}`;
      pill.textContent = `${e.intitule || ""}${e.client ? " (" + e.client + ")" : ""}`;
      if (
        e.source === "devis" &&
        !db.devis[e._idx]?.optionValidee &&
        normalizeDevisStatus(db.devis[e._idx]) !== "cancelled"
      ) {
        pill.title = "Cliquer pour valider l'option";
        pill.addEventListener("click", evt => {
          evt.stopPropagation();
          validateDevisOption(e._idx);
        });
      }
      evtsBox.appendChild(pill);
    });
    dayBox.appendChild(evtsBox);
    container.appendChild(dayBox);
    if (label) label.textContent = dateStr;
    renderEventsList(evts);
  }

  const btns = document.querySelectorAll(".btn-cal-view");
  btns.forEach(b => {
    b.classList.toggle("active", b.getAttribute("data-mode") === mode);
    if (!b._listenerAttached) {
      b.addEventListener("click", () => {
        calendarState.mode = b.getAttribute("data-mode");
        renderPlanning();
      });
      b._listenerAttached = true;
    }
  });

  const prev = document.getElementById("cal-prev");
  const next = document.getElementById("cal-next");
  if (prev && !prev._listenerAttached) {
    prev.addEventListener("click", () => {
      const d = new Date(calendarState.anchor + "T00:00:00");
      if (mode === "month") d.setMonth(d.getMonth() - 1);
      else if (mode === "week") d.setDate(d.getDate() - 7);
      else d.setDate(d.getDate() - 1);
      calendarState.anchor = formatDateLocal(d);
      renderPlanning();
    });
    prev._listenerAttached = true;
  }
  if (next && !next._listenerAttached) {
    next.addEventListener("click", () => {
      const d = new Date(calendarState.anchor + "T00:00:00");
      if (mode === "month") d.setMonth(d.getMonth() + 1);
      else if (mode === "week") d.setDate(d.getDate() + 7);
      else d.setDate(d.getDate() + 1);
      calendarState.anchor = formatDateLocal(d);
      renderPlanning();
    });
    next._listenerAttached = true;
  }
}

// ---- DASHBOARD ----
function renderDashboard() {
  const nbDevis = db.devis.filter(d => normalizeDevisStatus(d) === "option").length;
  const nbFactures = db.factures.length;
  const now = new Date();
  const ca = db.factures.reduce((sum, f) => sum + f.montant, 0);
  const caMois = db.factures.reduce((sum, f) => {
    if (!f.date) return sum;
    const d = new Date(f.date + "T00:00:00");
    if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) {
      return sum + f.montant;
    }
    return sum;
  }, 0);
  const facturesPayees = db.factures.filter(f => f.payee).length;
  const facturesNonPayees = nbFactures - facturesPayees;
  const moyenneFacture = nbFactures ? ca / nbFactures : 0;
  const tauxUrssaf = 0.1055;
  const urssafMois = caMois * tauxUrssaf;

  const topClientsMap = {};
  db.factures.forEach(f => {
    const name = db.clients[f.clientIndex]?.nom || "Client supprimé";
    if (!topClientsMap[name]) {
      topClientsMap[name] = { count: 0, total: 0 };
    }
    topClientsMap[name].count += 1;
    topClientsMap[name].total += f.montant || 0;
  });
  const topClients = Object.entries(topClientsMap)
    .map(([nom, data]) => ({ nom, ...data }))
    .sort((a, b) => b.count - a.count || b.total - a.total)
    .slice(0, 5);

  const today = new Date();
  const retard = db.factures.filter(f => {
    if (f.payee || !f.date) return false;
    const d = new Date(f.date + "T00:00:00");
    if (Number.isNaN(d.getTime())) return false;
    const diffDays = (today - d) / (1000 * 60 * 60 * 24);
    return diffDays > 30;
  });

  document.getElementById("nb-devis").textContent = nbDevis;
  document.getElementById("nb-factures").textContent = nbFactures;
  document.getElementById("ca-annee").textContent = ca.toFixed(2) + " EUR";
  document.getElementById("ca-mois").textContent = caMois.toFixed(2) + " EUR";
  document.getElementById("nb-factures-payees").textContent = facturesPayees;
  document.getElementById("nb-factures-non-payees").textContent = facturesNonPayees;
  const moyEl = document.getElementById("dash-moy-fac");
  if (moyEl) moyEl.textContent = moyenneFacture.toFixed(2) + " EUR";
  const urssafEl = document.getElementById("dash-urssaf");
  if (urssafEl) urssafEl.textContent = urssafMois.toFixed(2) + " EUR";
  const urssafBaseEl = document.getElementById("dash-urssaf-base");
  if (urssafBaseEl) urssafBaseEl.textContent = `Base: ${caMois.toFixed(2)} EUR x 10.55%`;
  const retardCountEl = document.getElementById("dash-retard-count");
  if (retardCountEl) retardCountEl.textContent = retard.length;

  const topList = document.getElementById("dash-top-clients");
  if (topList) {
    topList.innerHTML = "";
    if (!topClients.length) {
      topList.innerHTML = "<li>Aucun client pour l'instant.</li>";
    } else {
      topClients.forEach(c => {
        const li = document.createElement("li");
        li.innerHTML = `
          <div>
            <strong>${c.nom}</strong>
            <span>${c.count} facture${c.count > 1 ? "s" : ""}</span>
          </div>
          <em>${c.total.toFixed(2)} EUR</em>
        `;
        topList.appendChild(li);
      });
    }
  }

  const retardList = document.getElementById("dash-retard-list");
  if (retardList) {
    retardList.innerHTML = "";
    if (!retard.length) {
      retardList.innerHTML = "<li>Aucune facture en retard.</li>";
    } else {
      retard
        .sort((a, b) => new Date(a.date) - new Date(b.date))
        .forEach(f => {
          const client = db.clients[f.clientIndex]?.nom || "Client supprimé";
          const li = document.createElement("li");
          li.innerHTML = `
            <div>
              <strong>${f.ref}</strong>
              <span>${client} - ${f.date}</span>
            </div>
            <em>${(f.montant || 0).toFixed(2)} EUR</em>
          `;
          retardList.appendChild(li);
        });
    }
  }

  renderCaChart(now.getFullYear());
}

// ---- COMPTA ----
function renderCompta() {
  const ca = db.factures.reduce((sum, f) => sum + f.montant, 0);
  const nbFactures = db.factures.length;
  const caPayee = db.factures.reduce(
    (sum, f) => sum + (normalizeFactureStatus(f) === "payee" ? Number(f.montant || 0) : getAcompte(f)),
    0
  );
  const caAttente = db.factures.reduce((sum, f) => sum + getSolde(f, normalizeFactureStatus(f) === "payee"), 0);
  const tauxPayee = nbFactures ? (db.factures.filter(f => f.payee).length / nbFactures) * 100 : 0;
  const moyenne = nbFactures ? ca / nbFactures : 0;
  const tauxUrssaf = 0.1055;
  const tauxIr = 0.12;
  const netAnnuel = ca - ca * tauxUrssaf - ca * tauxIr;
  const targetYear = getTargetYear();

  document.getElementById("compta-ca-total").textContent = ca.toFixed(2) + " EUR";
  document.getElementById("compta-net-annuel").textContent = netAnnuel.toFixed(2) + " EUR";
  document.getElementById("compta-ca-payee").textContent = caPayee.toFixed(2) + " EUR";
  document.getElementById("compta-ca-attente").textContent = caAttente.toFixed(2) + " EUR";
  document.getElementById("compta-taux-payee").textContent = tauxPayee.toFixed(0) + "%";
  document.getElementById("compta-moyenne").textContent = moyenne.toFixed(2) + " EUR";
  document.getElementById("compta-nb-factures").textContent = nbFactures;

  // Décomposition mensuelle pour l'année ciblée
  const mensuel = Array.from({ length: 12 }, () => ({
    total: 0,
    paye: 0,
    attente: 0,
    nb: 0
  }));

  db.factures.forEach(f => {
    if (!f.date) return;
    const d = new Date(f.date + "T00:00:00");
    if (d.getFullYear() !== targetYear) return;
    const idx = d.getMonth();
    mensuel[idx].total += f.montant;
    mensuel[idx].paye += normalizeFactureStatus(f) === "payee" ? f.montant : getAcompte(f);
    mensuel[idx].attente += getSolde(f, normalizeFactureStatus(f) === "payee");
    mensuel[idx].nb += 1;
  });

  const tbody = document.getElementById("compta-mensuel-body");
  if (tbody) {
    tbody.innerHTML = "";
    mensuel.forEach((m, idx) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${MONTHS[idx]}</td>
        <td class="num">${m.total.toFixed(2)} EUR</td>
        <td class="num">${m.paye.toFixed(2)} EUR</td>
        <td class="num">${m.attente.toFixed(2)} EUR</td>
        <td class="num">${m.nb}</td>
      `;
      tbody.appendChild(tr);
    });
  }

  // URSSAF 10.55% sur CA total par mois
  const tbodyUrsa = document.getElementById("compta-ursa-body");
  if (tbodyUrsa) {
    tbodyUrsa.innerHTML = "";
    mensuel.forEach((m, idx) => {
      const taxe = m.total * tauxUrssaf;
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${MONTHS[idx]}</td>
        <td class="num">${m.total.toFixed(2)} EUR</td>
        <td class="num">${taxe.toFixed(2)} EUR</td>
      `;
      tbodyUrsa.appendChild(tr);
    });
  }

  // Impôt sur le revenu 12% sur CA total par mois
  const tbodyIr = document.getElementById("compta-ir-body");
  if (tbodyIr) {
    tbodyIr.innerHTML = "";
    mensuel.forEach((m, idx) => {
      const taxe = m.total * tauxIr;
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${MONTHS[idx]}</td>
        <td class="num">${m.total.toFixed(2)} EUR</td>
        <td class="num">${taxe.toFixed(2)} EUR</td>
      `;
      tbodyIr.appendChild(tr);
    });
  }

  // Récap net (CA - taxes)
  const tbodyNet = document.getElementById("compta-net-body");
  if (tbodyNet) {
    tbodyNet.innerHTML = "";
    mensuel.forEach((m, idx) => {
      const urssaf = m.total * tauxUrssaf;
      const ir = m.total * tauxIr;
      const net = m.total - urssaf - ir;
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${MONTHS[idx]}</td>
        <td class="num">${m.total.toFixed(2)} EUR</td>
        <td class="num">${urssaf.toFixed(2)} EUR</td>
        <td class="num">${ir.toFixed(2)} EUR</td>
        <td class="num">${net.toFixed(2)} EUR</td>
      `;
      tbodyNet.appendChild(tr);
    });
  }
}

// ---- EXPORT ----
function setupExportButtons() {
  const btn = document.getElementById("export-devis");
  if (!btn) return;

  btn.addEventListener("click", () => {
    if (!db.devis.length) {
      alert("Aucun devis a exporter");
      return;
    }

  const header = ["Ref", "Client", "Date", "Montant", "Acompte", "Solde", "Statut", "Description"];
  const rows = db.devis.map(d => {
    const client = db.clients[d.clientIndex]?.nom || "Client supprime";
    const montant = (d.montant ?? 0).toFixed(2);
    const acompte = getAcompte(d).toFixed(2);
    const solde = getSolde(d).toFixed(2);
      const statut = getStatusMeta(DEVIS_STATUSES, normalizeDevisStatus(d)).label;
      return [d.ref, client, d.date, montant, acompte, solde, statut, d.desc];
    });

    const csv = [header, ...rows]
      .map(line => line.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(";"))
      .join("\n");

    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "devis.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });
}

// ---- CHART ----
function renderCaChart(year) {
  const container = document.getElementById("ca-chart");
  if (!container) return;

  const paidTotals = Array(12).fill(0);
  const unpaidTotals = Array(12).fill(0);
  db.factures.forEach(f => {
    if (!f.date) return;
    const d = new Date(f.date + "T00:00:00");
    if (d.getFullYear() === year) {
      if (f.payee) {
        paidTotals[d.getMonth()] += f.montant;
      } else {
        paidTotals[d.getMonth()] += getAcompte(f);
        unpaidTotals[d.getMonth()] += getSolde(f);
      }
    }
  });

  const totals = paidTotals.map((v, idx) => v + unpaidTotals[idx]);
  const max = Math.max(...totals, 1);
  container.innerHTML = "";

  totals.forEach((val, idx) => {
    const bar = document.createElement("div");
    bar.className = "bar";
    const height = Math.round((val / max) * 100);
    bar.style.height = height + "%";
    const stack = document.createElement("div");
    stack.className = "bar-stack";

    if (val > 0) {
      const paidSeg = document.createElement("div");
      paidSeg.className = "bar-seg paid";
      paidSeg.style.height = `${Math.round((paidTotals[idx] / val) * 100)}%`;
      const unpaidSeg = document.createElement("div");
      unpaidSeg.className = "bar-seg unpaid";
      unpaidSeg.style.height = `${Math.round((unpaidTotals[idx] / val) * 100)}%`;
      stack.appendChild(unpaidSeg);
      stack.appendChild(paidSeg);
    }

    const valueSpan = document.createElement("span");
    valueSpan.className = "bar-value";
    valueSpan.textContent = val ? val.toFixed(0) : "";
    const labelSpan = document.createElement("span");
    labelSpan.className = "bar-label";
    labelSpan.textContent = MONTHS[idx];
    bar.appendChild(stack);
    bar.appendChild(valueSpan);
    bar.appendChild(labelSpan);
    bar.addEventListener("click", () => {
      filterFacturesByMonth = { month: idx, year };
      setView("factures");
      renderFactures();
    });
    container.appendChild(bar);
  });
}
