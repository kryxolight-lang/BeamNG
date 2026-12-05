/**
 * Typed event bus used to decouple systems (physics -> renderer/audio/HUD).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (...args: any[]) => void;

export class EventBus<M extends { [K in keyof M]: any[] }> {
  private handlers = new Map<keyof M, Set<Handler>>();

  on<K extends keyof M>(type: K, fn: (...args: M[K]) => void): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(fn as Handler);
    return () => this.off(type, fn);
  }

  once<K extends keyof M>(type: K, fn: (...args: M[K]) => void): () => void {
    const off = this.on(type, ((...args: M[K]) => {
      off();
      fn(...args);
    }) as (...args: M[K]) => void);
    return off;
  }

  off<K extends keyof M>(type: K, fn: (...args: M[K]) => void) {
    this.handlers.get(type)?.delete(fn as Handler);
  }

  emit<K extends keyof M>(type: K, ...args: M[K]) {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const fn of set) (fn as Handler)(...args);
  }

  clear() {
    this.handlers.clear();
  }
}
