async function load() {
  const state = await browser.runtime.sendMessage({ type: "GET_STATE" });
  const p = state.policy;
  document.getElementById("idleMinutes").value = p.idleMinutes;
  document.getElementById("whitelist").value = (p.whitelist || []).join("\n");
  document.getElementById("blacklist").value = (p.blacklist || []).join("\n");
  document.getElementById("protectPinned").checked = Boolean(p.protectPinned);
  document.getElementById("protectAudible").checked = Boolean(p.protectAudible);
  document.getElementById("mirrorToBookmarks").checked = Boolean(p.mirrorToBookmarks);
}

document.getElementById("save").addEventListener("click", async () => {
  const splitLines = (id) =>
    document.getElementById(id).value.split("\n").map((s) => s.trim()).filter(Boolean);

  await browser.runtime.sendMessage({
    type: "UPDATE_POLICY",
    policy: {
      idleMinutes: Math.max(1, Number(document.getElementById("idleMinutes").value || 10)),
      whitelist: splitLines("whitelist"),
      blacklist: splitLines("blacklist"),
      protectPinned: document.getElementById("protectPinned").checked,
      protectAudible: document.getElementById("protectAudible").checked,
      mirrorToBookmarks: document.getElementById("mirrorToBookmarks").checked
    }
  });
  const status = document.getElementById("status");
  status.textContent = "Saved & Synced";
  setTimeout(() => (status.textContent = ""), 2000);
});

load();
