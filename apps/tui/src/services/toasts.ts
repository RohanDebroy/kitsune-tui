/** Transient toast notifications (spec Phase 7): fire-and-forget view state, auto-expiring. */

export type ToastKind = "error" | "done" | "info";

export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
}

type Listener = (toasts: Toast[]) => void;

interface ToastEntry extends Toast {
  timer: ReturnType<typeof setTimeout>;
}

export class ToastService {
  readonly #ttlMs: number;
  readonly #max: number;
  readonly #entries: ToastEntry[] = [];
  readonly #listeners = new Set<Listener>();
  #nextId = 1;

  constructor(opts?: { ttlMs?: number; max?: number }) {
    this.#ttlMs = opts?.ttlMs ?? 4_000;
    this.#max = opts?.max ?? 3;
  }

  push(kind: ToastKind, message: string): number {
    const id = this.#nextId++;
    const timer = setTimeout(() => this.#expire(id), this.#ttlMs);
    // Never let a pending toast hold the process open on quit.
    (timer as { unref?: () => void }).unref?.();
    this.#entries.push({ id, kind, message, timer });
    while (this.#entries.length > this.#max) {
      const dropped = this.#entries.shift()!;
      clearTimeout(dropped.timer);
    }
    this.#emit();
    return id;
  }

  dismiss(id: number): void {
    this.#expire(id);
  }

  /** Clear all pending expiry timers (quit path). Toasts stay listed; they just never expire. */
  dispose(): void {
    for (const entry of this.#entries) clearTimeout(entry.timer);
  }

  list(): Toast[] {
    return this.#entries.map(({ id, kind, message }) => ({ id, kind, message }));
  }

  subscribe(cb: Listener): () => void {
    this.#listeners.add(cb);
    cb(this.list());
    return () => {
      this.#listeners.delete(cb);
    };
  }

  #expire(id: number): void {
    const idx = this.#entries.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const [entry] = this.#entries.splice(idx, 1);
    clearTimeout(entry!.timer);
    this.#emit();
  }

  #emit(): void {
    const list = this.list();
    for (const cb of this.#listeners) cb(list);
  }
}
