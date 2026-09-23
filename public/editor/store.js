import { same } from './util.js';

// View-only keys: undo/redo never changes them (undoing a trim shouldn't close Phone mode).
const TRANSIENT = ['selection', 'view', 'phoneUi', 'quality'];
const LIMIT = 200;

// Undo can bring back a state without the selected item; its inspector would show dead values.
const SELECTABLE = { text: (s) => s.texts, caption: (s) => s.captions?.segments, audio: (s) => s.audio?.tracks, sticker: (s) => s.stickers };

const clone = (value) => JSON.parse(JSON.stringify(value));
const durable = (s) => JSON.stringify(Object.entries(s).filter(([key]) => !TRANSIENT.includes(key)));

export function createStore(initial) {
  let state = clone(initial);
  // Last committed state: a drag sets with history:false and its final history:true set
  // pushes this, so the whole drag is one undo step.
  let base = clone(state);
  const undoStack = [];
  const redoStack = [];
  const listeners = new Set();

  const emit = (prev) => {
    for (const fn of [...listeners]) fn(state, prev);
  };

  function commit() {
    if (durable(base) !== durable(state)) {
      undoStack.push(base);
      if (undoStack.length > LIMIT) undoStack.shift();
      redoStack.length = 0;
    }
    base = clone(state);
  }

  function restore(snapshot) {
    const prev = state;
    const next = clone(snapshot);
    for (const key of TRANSIENT) if (key in prev) next[key] = prev[key];
    const { type, id } = next.selection ?? {};
    if (SELECTABLE[type] && id !== 'original' && !SELECTABLE[type](next)?.some((item) => item.id === id)) next.selection = { type: null, id: null };
    state = next;
    base = clone(state);
    emit(prev);
  }

  // system: a change the app makes by itself (e.g. fitting the output to the source), applied
  // to the undo base too so it never becomes an undo step of its own.
  function set(patch, { history = true, system = false } = {}) {
    const changes = typeof patch === 'function' ? patch(state) : patch;
    const keys = Object.keys(changes ?? {}).filter((key) => !same(state[key], changes[key]));
    if (!keys.length) {
      if (history) commit();
      return;
    }
    const prev = state;
    state = { ...state };
    for (const key of keys) state[key] = clone(changes[key]);
    if (system) for (const key of keys) base[key] = clone(changes[key]);
    else if (history) commit();
    emit(prev);
  }

  return {
    get: () => state,
    set,
    commit,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    undo() {
      commit();
      const snapshot = undoStack.pop();
      if (!snapshot) return;
      redoStack.push(clone(state));
      restore(snapshot);
    },
    redo() {
      commit();
      const snapshot = redoStack.pop();
      if (!snapshot) return;
      undoStack.push(clone(state));
      restore(snapshot);
    },
    canUndo: () => undoStack.length > 0 || durable(base) !== durable(state),
    canRedo: () => redoStack.length > 0,
  };
}
