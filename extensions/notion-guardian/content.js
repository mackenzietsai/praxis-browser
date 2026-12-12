// Praxis Notion Draft Guardian (content.js)
// Auto-saves unsent Notion AI chat prompts & editable drafts to localStorage
// every 500ms and offers one-click restore after any unexpected reload.

(() => {
  const STORAGE_PREFIX = "praxis_notion_draft_v1::";
  const MAX_AGE_MS = 24 * 60 * 60 * 1000;
  let saveTimer = null;
  let activeField = null;

  function pageKey() {
    return STORAGE_PREFIX + location.origin + location.pathname;
  }

  function isDraftField(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.isContentEditable) {
      // Prioritize Notion AI prompt / comment / modal inputs
      const role = el.getAttribute("role") || "";
      const placeholder = (el.getAttribute("placeholder") || el.getAttribute("aria-label") || "").toLowerCase();
      return (
        role === "textbox" ||
        placeholder.includes("ask") ||
        placeholder.includes("ai") ||
        placeholder.includes("comment") ||
        Boolean(el.closest("[class*='assistant'], [class*='ai-'], [role='dialog']"))
      );
    }
    return false;
  }

  function readText(el) {
    return el.tagName === "TEXTAREA" ? el.value : (el.innerText || el.textContent || "");
  }

  function saveDraft(text) {
    const trimmed = text.trim();
    if (!trimmed) {
      localStorage.removeItem(pageKey());
      return;
    }
    localStorage.setItem(
      pageKey(),
      JSON.stringify({ text, savedAt: Date.now(), url: location.href })
    );
  }

  function loadDraft() {
    try {
      const raw = localStorage.getItem(pageKey());
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed?.text || Date.now() - parsed.savedAt > MAX_AGE_MS) {
        localStorage.removeItem(pageKey());
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function showRestorePill(draft) {
    if (document.getElementById("praxis-draft-pill")) return;
    const pill = document.createElement("div");
    pill.id = "praxis-draft-pill";
    Object.assign(pill.style, {
      position: "fixed",
      bottom: "18px",
      right: "18px",
      zIndex: "999999",
      background: "#1c1c1e",
      color: "#f5f5f7",
      border: "1px solid rgba(255,255,255,0.18)",
      borderRadius: "999px",
      padding: "8px 14px",
      fontSize: "12.5px",
      fontFamily: "-apple-system, BlinkMacSystemFont, system-ui, sans-serif",
      boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
      display: "flex",
      alignItems: "center",
      gap: "10px"
    });

    const label = document.createElement("span");
    label.textContent = `🛡 Saved draft (${draft.text.length} chars)`;
    pill.appendChild(label);

    const btnCopy = document.createElement("button");
    btnCopy.textContent = "Copy / Restore";
    Object.assign(btnCopy.style, {
      background: "#0a84ff",
      color: "#fff",
      border: "none",
      borderRadius: "999px",
      padding: "4px 10px",
      cursor: "pointer",
      fontWeight: "600",
      fontSize: "12px"
    });
    btnCopy.addEventListener("click", async () => {
      if (activeField && document.contains(activeField)) {
        if (activeField.tagName === "TEXTAREA") {
          activeField.value = draft.text;
          activeField.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          activeField.focus();
          document.execCommand("insertText", false, draft.text);
        }
      }
      try {
        await navigator.clipboard.writeText(draft.text);
      } catch {}
      btnCopy.textContent = "Restored!";
      setTimeout(() => pill.remove(), 1200);
    });
    pill.appendChild(btnCopy);

    const btnDismiss = document.createElement("button");
    btnDismiss.textContent = "×";
    Object.assign(btnDismiss.style, {
      background: "transparent",
      color: "#98989d",
      border: "none",
      cursor: "pointer",
      fontSize: "15px"
    });
    btnDismiss.addEventListener("click", () => {
      localStorage.removeItem(pageKey());
      pill.remove();
    });
    pill.appendChild(btnDismiss);

    document.body.appendChild(pill);
  }

  document.addEventListener("input", (e) => {
    const target = e.target;
    if (!isDraftField(target)) return;
    activeField = target;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveDraft(readText(target)), 500);
  }, true);

  // Clear saved draft on intentional Enter submit (without Shift)
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && isDraftField(e.target)) {
      setTimeout(() => {
        if (!readText(e.target).trim()) {
          localStorage.removeItem(pageKey());
        }
      }, 300);
    }
  }, true);

  // Offer restore on page load if a recent unsent draft exists
  const existing = loadDraft();
  if (existing) {
    setTimeout(() => showRestorePill(existing), 1500);
  }
})();
