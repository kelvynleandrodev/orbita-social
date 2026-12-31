// "Bastidores": registra cada leitura/escrita no banco para você enxergar
// o que uma rede social faz por trás de cada toque.
import { handleFirestoreError } from './firebase.js';

const entries = [];
const listeners = new Set();
const MAX = 120;

export const stats = { reads: 0, writes: 0, listens: 0, docs: 0 };

export function onTrace(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getEntries() {
  return entries;
}

export function logOp(entry) {
  const e = { id: Math.random().toString(36).slice(2), at: new Date(), ...entry };
  entries.unshift(e);
  if (entries.length > MAX) entries.pop();
  if (e.kind === 'read') stats.reads++;
  if (e.kind === 'write') stats.writes++;
  if (e.kind === 'listen') stats.listens++;
  if (typeof e.docs === 'number') stats.docs += e.docs;
  listeners.forEach((fn) => fn(e));
}

/**
 * Executa uma operação no banco medindo tempo e registrando nos Bastidores.
 * kind: 'read' | 'write'
 */
export async function traced({ kind, op, label, path, detail = '', countDocs }, fn) {
  const t0 = performance.now();
  try {
    const result = await fn();
    const ms = Math.round(performance.now() - t0);
    let docs;
    if (countDocs) docs = countDocs(result);
    logOp({ kind, label, path, detail, ms, docs, ok: true });
    return result;
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    logOp({ kind, label, path, detail, ms, ok: false, error: err?.message || String(err) });
    handleFirestoreError(err, op, path);
  }
}
