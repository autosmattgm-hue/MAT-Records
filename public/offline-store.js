// Device-local cache and sync queue for the installed app. Data is scoped to
// the last authenticated shop/user on this browser; it is never shared across
// devices and the server remains the source of truth after synchronization.
'use strict';
const OfflineStore = (() => {
  const DB = 'mat-records-offline-v1', VERSION = 1;
  const open = () => new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, VERSION);
    request.onupgradeneeded = () => { const db = request.result; db.createObjectStore('cache'); db.createObjectStore('queue', { keyPath: 'id' }); db.createObjectStore('meta'); };
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  const tx = async (store, mode, fn) => { const db = await open(); return new Promise((resolve, reject) => { const t = db.transaction(store, mode), s = t.objectStore(store); let out; try { out = fn(s); } catch (e) { reject(e); return; } t.oncomplete = () => resolve(out); t.onerror = () => reject(t.error); }); };
  const key = (scope, url) => `${scope || 'last'}|${url}`;
  return {
    async put(scope, url, value) { return tx('cache', 'readwrite', s => s.put({ value, at: Date.now() }, key(scope, url))); },
    async get(scope, url) { const db = await open(); return new Promise((resolve, reject) => { const r = db.transaction('cache').objectStore('cache').get(key(scope, url)); r.onsuccess = () => resolve(r.result && r.result.value); r.onerror = () => reject(r.error); }); },
    async setMeta(name, value) { return tx('meta', 'readwrite', s => s.put(value, name)); },
    async getMeta(name) { const db = await open(); return new Promise((resolve, reject) => { const r = db.transaction('meta').objectStore('meta').get(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }); },
    async enqueue(entry) { return tx('queue', 'readwrite', s => s.put({ ...entry, id: crypto.randomUUID(), at: Date.now() })); },
    async queued(scope) { const db = await open(); return new Promise((resolve, reject) => { const r = db.transaction('queue').objectStore('queue').getAll(); r.onsuccess = () => resolve(r.result.filter(x => x.scope === scope).sort((a, b) => a.at - b.at)); r.onerror = () => reject(r.error); }); },
    async remove(id) { return tx('queue', 'readwrite', s => s.delete(id)); },
    async clearScope(scope) { const items = await this.queued(scope); await Promise.all(items.map(x => this.remove(x.id))); },
    async flush(scope) {
      const items = await this.queued(scope); let sent = 0;
      for (const item of items) {
        const response = await fetch(item.url, { method: item.method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(item.body) });
        if (!response.ok) throw new Error('A saved offline change needs attention before it can sync.');
        await this.remove(item.id); sent++;
      }
      return sent;
    }
  };
})();
