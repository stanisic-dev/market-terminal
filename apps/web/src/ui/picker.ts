import { icon, esc } from "./dom.js";

export interface PickerItem {
  id: string;
  name: string;
  disabled?: boolean;
  hint?: string;
}

/** Custom listbox dropdown (keyboard: Enter/Space opens, arrows move, Esc closes). */
export class SymbolPicker {
  private open = false;
  private items: PickerItem[] = [];
  private value = "";
  private readonly btn: HTMLButtonElement;
  private readonly list: HTMLUListElement;

  constructor(
    private readonly root: HTMLElement,
    private readonly onChange: (id: string) => void,
  ) {
    this.btn = document.createElement("button");
    this.btn.className = "btn";
    this.btn.type = "button";
    this.btn.setAttribute("aria-haspopup", "listbox");
    this.btn.setAttribute("aria-expanded", "false");
    this.btn.title = "Instrument (1-4)";
    this.list = document.createElement("ul");
    this.list.setAttribute("role", "listbox");
    this.list.hidden = true;
    root.append(this.btn, this.list);
    this.btn.addEventListener("click", () => this.toggle());
    this.list.addEventListener("keydown", (e) => this.onKey(e));
    document.addEventListener("pointerdown", (e) => {
      if (this.open && !root.contains(e.target as Node)) this.toggle(false);
    });
  }

  set(items: PickerItem[], value: string): void {
    this.items = items;
    this.value = value;
    this.btn.innerHTML = `${icon("coin")}<span>${esc(value)}-PERP</span>${icon("chevron")}`;
    this.list.innerHTML = items
      .map(
        (it, i) =>
          `<li role="option" tabindex="-1" data-id="${esc(it.id)}" aria-selected="${it.id === value}" aria-disabled="${!!it.disabled}" ${it.hint ? `title="${esc(it.hint)}"` : ""}>${icon("coin")}<b>${esc(it.id)}</b><span class="name">${esc(it.name)}</span><kbd>${i + 1}</kbd></li>`,
      )
      .join("");
    this.list.querySelectorAll("li").forEach((li) =>
      li.addEventListener("click", () => {
        if (li.getAttribute("aria-disabled") === "true") return;
        this.pick(li.dataset.id!);
      }),
    );
  }

  private pick(id: string): void {
    this.toggle(false);
    if (id !== this.value) this.onChange(id);
    this.btn.focus();
  }

  toggle(force?: boolean): void {
    this.open = force ?? !this.open;
    this.list.hidden = !this.open;
    this.btn.setAttribute("aria-expanded", String(this.open));
    if (this.open)
      (
        this.list.querySelector<HTMLElement>("[aria-selected='true']") ?? this.list.querySelector<HTMLElement>("li")
      )?.focus();
  }

  private onKey(e: KeyboardEvent): void {
    const lis = [...this.list.querySelectorAll<HTMLElement>("li")];
    const i = lis.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      lis[(i + (e.key === "ArrowDown" ? 1 : lis.length - 1)) % lis.length]?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      const li = lis[i];
      if (li && li.getAttribute("aria-disabled") !== "true") this.pick(li.dataset.id!);
    } else if (e.key === "Escape") {
      this.toggle(false);
      this.btn.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }
}
