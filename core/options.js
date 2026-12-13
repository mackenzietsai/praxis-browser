// Praxis Browser Core — Policy Options (chrome://praxis/content/options.js)

const { PraxisTabGroups } = ChromeUtils.importESModule(
  "resource://praxis/PraxisTabGroups.sys.mjs"
);

async function load() {
  await PraxisTabGroups.ensureInitialized();
  const p = PraxisTabGroups.policy;
  document.getElementById("idleMinutes").value = p.idleMinutes;
  document.getElementById("whitelist").value = (p.whitelist || []).join("\n");
  document.getElementById("blacklist").value = (p.blacklist || []).join("\n");
  document.getElementById("protectPinned").checked = Boolean(p.protectPinned);
  document.getElementById("protectAudible").checked = Boolean(p.protectAudible);
  document.getElementById("mirrorToBookmarks").checked = Boolean(p.mirrorToBookmarks);
}

document.getElementById("save").addEventListener("click", () => {
  const splitLines = (id) =>
    document.getElementById(id).value.split("\n").map((s) => s.trim()).filter(Boolean);

  PraxisTabGroups.updatePolicy({
    idleMinutes: Math.max(1, Number(document.getElementById("idleMinutes").value || 10)),
    whitelist: splitLines("whitelist"),
    blacklist: splitLines("blacklist"),
    protectPinned: document.getElementById("protectPinned").checked,
    protectAudible: document.getElementById("protectAudible").checked,
    mirrorToBookmarks: document.getElementById("mirrorToBookmarks").checked
  });
  const status = document.getElementById("status");
  status.textContent = "Saved & Synced";
  setTimeout(() => {
    status.textContent = "";
  }, 2000);
});

load();
