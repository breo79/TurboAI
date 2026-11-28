/**
 * Lightweight event bus for decoupled communication between core, providers,
 * features, and UI modules.
 */

export class EventBus {
  constructor() {
    this._listeners = new Map();
  }

  on(event, listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('EventBus listener must be a function.');
    }
    let set = this._listeners.get(event);
    if (!set) {
      set = new Set();
      this._listeners.set(event, set);
    }
    set.add(listener);
    return () => this.off(event, listener);
  }

  once(event, listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('EventBus listener must be a function.');
    }
    const unsubscribe = this.on(event, (payload) => {
      unsubscribe();
      listener(payload);
    });
    return unsubscribe;
  }

  off(event, listener) {
    const set = this._listeners.get(event);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) {
      this._listeners.delete(event);
    }
  }

  emit(event, payload) {
    const set = this._listeners.get(event);
    if (!set || set.size === 0) return;

    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch (err) {
        console.error(`[TurboAI EventBus] Listener error on "${event}":`, err);
      }
    }
  }

  clear() {
    this._listeners.clear();
  }
}
