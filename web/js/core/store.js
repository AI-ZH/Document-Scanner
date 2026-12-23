/**
 * IndexedDB persistence for documents and their binary blobs.
 * Falls back to an in-memory store when IndexedDB is unavailable
 * (e.g. some private-browsing modes) so the app still works for a session.
 *
 * Stores:
 *   docs  keyPath "id"   → document metadata (pages, thumbs, settings)
 *   blobs keyPath "key"  → { key, blob }  (originals, processed pages, OCR)
 */

const DB_NAME = 'document-scanner';
const DB_VERSION = 1;

class MemoryBackend {
  constructor() { this.docs = new Map(); this.blobs = new Map(); }
  async getAllDocs() { return Array.from(this.docs.values()); }
  async putDoc(doc) { this.docs.set(doc.id, JSON.parse(JSON.stringify(doc))); }
  async deleteDoc(id) { this.docs.delete(id); for (const k of Array.from(this.blobs.keys())) if (k.startsWith(id + ':')) this.blobs.delete(k); }
  async putBlob(key, blob) { this.blobs.set(key, blob); }
  async getBlob(key) { return this.blobs.get(key) || null; }
  async deleteBlob(key) { this.blobs.delete(key); }
  async deleteBlobsByPrefix(prefix) { for (const k of Array.from(this.blobs.keys())) if (k.startsWith(prefix)) this.blobs.delete(k); }
}

class IdbBackend {
  constructor(db) { this.db = db; }

  static open() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') { reject(new Error('no indexedDB')); return; }
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('docs')) db.createObjectStore('docs', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'key' });
      };
      req.onsuccess = () => resolve(new IdbBackend(req.result));
      req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
      req.onblocked = () => reject(new Error('indexedDB blocked'));
    });
  }

  tx(store, mode, fn) {
    return new Promise((resolve, reject) => {
      const t = this.db.transaction(store, mode);
      const os = t.objectStore(store);
      let result;
      Promise.resolve(fn(os)).then((r) => { result = r; }).catch(reject);
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error || new Error('idb tx error'));
      t.onabort = () => reject(t.error || new Error('idb tx aborted'));
    });
  }

  req(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  getAllDocs() {
    return this.tx('docs', 'readonly', (os) => this.req(os.getAll()));
  }
  putDoc(doc) {
    return this.tx('docs', 'readwrite', (os) => this.req(os.put(doc)));
  }
  async deleteDoc(id) {
    await this.tx('docs', 'readwrite', (os) => this.req(os.delete(id)));
    await this.deleteBlobsByPrefix(id + ':');
  }
  putBlob(key, blob) {
    return this.tx('blobs', 'readwrite', (os) => this.req(os.put({ key, blob })));
  }
  async getBlob(key) {
    const rec = await this.tx('blobs', 'readonly', (os) => this.req(os.get(key)));
    return rec ? rec.blob : null;
  }
  deleteBlob(key) {
    return this.tx('blobs', 'readwrite', (os) => this.req(os.delete(key)));
  }
  deleteBlobsByPrefix(prefix) {
    return new Promise((resolve) => {
      const t = this.db.transaction('blobs', 'readwrite');
      const os = t.objectStore('blobs');
      const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
      const req = os.openCursor(range);
      req.onsuccess = () => {
        const cur = req.result;
        if (cur) { cur.delete(); cur.continue(); }
      };
      t.oncomplete = () => resolve();
      t.onerror = () => resolve();
    });
  }
}

let backendPromise = null;
let backendIsMemory = false;

async function getBackend() {
  if (!backendPromise) {
    backendPromise = IdbBackend.open().catch((e) => {
      console.warn('[store] IndexedDB unavailable, using memory store:', e);
      return new MemoryBackend();
    }).then((b) => { backendIsMemory = b instanceof MemoryBackend; return b; });
  }
  return backendPromise;
}

export const store = {
  /** False when IndexedDB could not be opened and data only lives in RAM. */
  async isPersistent() {
    await getBackend();
    return !backendIsMemory;
  },
  async listDocs() {
    const b = await getBackend();
    const docs = await b.getAllDocs();
    return docs.filter((d) => !d.trashedAt && d.pages && d.pages.length).sort((a, b2) => (b2.updatedAt || 0) - (a.updatedAt || 0));
  },
  async listTrashedDocs() {
    const b = await getBackend();
    const docs = await b.getAllDocs();
    return docs.filter((d) => !!d.trashedAt);
  },
  async getDoc(id) {
    const b = await getBackend();
    const docs = await b.getAllDocs();
    return docs.find((d) => d.id === id) || null;
  },
  async putDoc(doc) {
    const b = await getBackend();
    doc.updatedAt = Date.now();
    await b.putDoc(doc);
  },
  async deleteDoc(id) {
    const b = await getBackend();
    await b.deleteDoc(id);
  },
  async putBlob(key, blob) {
    const b = await getBackend();
    await b.putBlob(key, blob);
  },
  async getBlob(key) {
    const b = await getBackend();
    return b.getBlob(key);
  },
  async deleteBlob(key) {
    const b = await getBackend();
    await b.deleteBlob(key);
  },
  async deleteBlobsByPrefix(prefix) {
    const b = await getBackend();
    await b.deleteBlobsByPrefix(prefix);
  },
  blobKey(docId, pageId, kind) {
    return `${docId}:${pageId}:${kind}`;
  },
};