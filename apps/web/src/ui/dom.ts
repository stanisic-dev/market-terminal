/** Tiny DOM helpers: no framework, the terminal draws on canvas and only tables/chrome are DOM. */
export function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el;
}

export function icon(id: string, cls = "ico"): string {
  return `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export const VENUE_LABEL: Record<string, string> = {
  binance: "Binance",
  bybit: "Bybit",
  hyperliquid: "Hyperliquid",
  all: "All venues",
};

/** Accessible segmented radio group built from buttons. */
export function segmented<T extends string | number>(
  root: HTMLElement,
  items: readonly { value: T; label: string; icon?: string; dot?: string; title?: string }[],
  value: T,
  onChange: (v: T) => void,
): (v: T) => void {
  root.innerHTML = "";
  const buttons = items.map((it) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset.value = String(it.value);
    if (it.title) b.title = it.title;
    b.innerHTML = `${it.dot ? `<span class="dot v-${it.dot}"></span>` : ""}${it.icon ? icon(it.icon) : ""}<span>${esc(it.label)}</span>`;
    b.addEventListener("click", () => {
      set(it.value);
      onChange(it.value);
    });
    root.appendChild(b);
    return b;
  });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = buttons.findIndex((b) => b.getAttribute("aria-checked") === "true");
    const n = (i + (e.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length;
    buttons[n]!.click();
    buttons[n]!.focus();
    e.preventDefault();
  });
  function set(v: T): void {
    for (const b of buttons) {
      const on = b.dataset.value === String(v);
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    }
  }
  set(value);
  return set;
}

export function toast(message: string, kind: "info" | "warn" = "info", ms = 6000): void {
  const root = document.getElementById("toasts");
  if (!root) return;
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.innerHTML = `${icon(kind === "warn" ? "warn" : "info")}<span>${esc(message)}</span>`;
  root.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

/** Branded modal with focus trap, Esc and backdrop close. Returns a close function. */
export function modal(title: string, iconId: string, bodyHtml: string): () => void {
  const root = $("modal-root");
  const prev = document.activeElement as HTMLElement | null;
  const wrap = document.createElement("div");
  wrap.className = "backdrop";
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <header>${icon(iconId)}<h2 id="modal-title">${esc(title)}</h2><span class="grow"></span>
    <button class="btn icon" data-close aria-label="Close">${icon("close")}</button></header>${bodyHtml}</div>`;
  root.appendChild(wrap);
  const focusables = () => [
    ...wrap.querySelectorAll<HTMLElement>(
      "button:not([disabled]), a[href], input, select, [tabindex]:not([tabindex='-1'])",
    ),
  ];
  const close = () => {
    wrap.remove();
    document.removeEventListener("keydown", onKey, true);
    prev?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      const f = focusables();
      if (!f.length) return;
      const first = f[0]!;
      const last = f[f.length - 1]!;
      if (!wrap.contains(document.activeElement)) {
        first.focus();
        e.preventDefault();
      } else if (e.shiftKey && document.activeElement === first) {
        last.focus();
        e.preventDefault();
      } else if (!e.shiftKey && document.activeElement === last) {
        first.focus();
        e.preventDefault();
      }
    } else {
      e.stopPropagation();
    }
  };
  document.addEventListener("keydown", onKey, true);
  wrap.addEventListener("click", (e) => {
    if (e.target === wrap || (e.target as HTMLElement).closest("[data-close]")) close();
  });
  focusables()[0]?.focus();
  // a key that opened the dialog can still move focus after this call returns; claim it again
  setTimeout(() => {
    if (wrap.isConnected && !wrap.contains(document.activeElement)) focusables()[0]?.focus();
  }, 0);
  return close;
}
