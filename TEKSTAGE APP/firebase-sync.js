const config = window.TEKSTAGE_FIREBASE_CONFIG || {};
const isConfigured =
  config.apiKey &&
  config.projectId &&
  !String(config.apiKey).includes("REMPLACE_MOI") &&
  !String(config.projectId).includes("REMPLACE_MOI");

let cloudDb = null;
let cloudDocRef = null;
let lastSavedHash = "";
let lastRemoteHash = "";

function hashData(data) {
  try {
    return JSON.stringify(data || {});
  } catch (err) {
    return "";
  }
}

async function initCloud({ onRemoteData } = {}) {
  if (!isConfigured) {
    console.warn("Firebase non configure: renseigne firebase-config.js");
    return { enabled: false };
  }

  const [{ initializeApp }, firestore] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js"),
    import("https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js")
  ]);

  const { getFirestore, doc, onSnapshot } = firestore;
  const app = initializeApp(config);
  cloudDb = getFirestore(app);
  cloudDocRef = doc(cloudDb, "tekstage", "main");

  onSnapshot(
    cloudDocRef,
    snapshot => {
      if (!snapshot.exists()) return;
      const payload = snapshot.data();
      const remoteData = payload?.data;
      const remoteHash = hashData(remoteData);
      if (!remoteData || remoteHash === lastSavedHash || remoteHash === lastRemoteHash) return;
      lastRemoteHash = remoteHash;
      if (typeof onRemoteData === "function") onRemoteData(remoteData);
    },
    error => {
      console.error("Synchro Firestore impossible", error);
    }
  );

  return { enabled: true };
}

async function saveCloud(data) {
  if (!cloudDocRef || !cloudDb) return false;
  const [{ setDoc, serverTimestamp }] = await Promise.all([
    import("https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js")
  ]);
  const nextHash = hashData(data);
  if (!nextHash || nextHash === lastSavedHash) return true;
  await setDoc(
    cloudDocRef,
    {
      data,
      updatedAt: serverTimestamp()
    },
    { merge: true }
  );
  lastSavedHash = nextHash;
  return true;
}

window.TEKSTAGE_CLOUD = {
  isConfigured,
  init: initCloud,
  save: saveCloud
};
