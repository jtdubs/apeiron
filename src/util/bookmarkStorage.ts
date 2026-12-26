import { type FloatExp, normalizeFloatExp } from './floatExp';
import type { ProjectionMode } from '../ui/stores/viewportStore';

export const BOOKMARK_DB_NAME = 'apeiron-user-bookmarks';
export const BOOKMARK_DB_VERSION = 1;
export const BOOKMARK_STORE_NAME = 'bookmarks';

export type BookmarkStorageMode = 'indexeddb' | 'memory';

export interface StoredUserBookmarkRecord {
  id: string;
  name: string;
  description: string;
  anchorZr: string;
  anchorZi: string;
  anchorCr: string;
  anchorCi: string;
  zoomExp: FloatExp;
  sliceAngle: number;
  exponent: number;
  roll: number;
  projectionMode: ProjectionMode;
  createdAt: number;
  thumbnailBlob: Blob | null;
}

export interface BookmarkMetadataPatch {
  name: string;
  description: string;
}

let cachedDb: IDBDatabase | null = null;
let openPromise: Promise<IDBDatabase | null> | null = null;
let useMemoryFallback = false;
const memoryStore = new Map<string, StoredUserBookmarkRecord>();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isBlobLike(value: unknown): value is Blob {
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    return true;
  }
  return (
    isPlainObject(value) &&
    typeof value.size === 'number' &&
    typeof value.type === 'string' &&
    typeof value.arrayBuffer === 'function'
  );
}

/**
 * Validates and normalizes a persisted bookmark record, returning `null` for
 * malformed or corrupt entries so listing remains resilient.
 */
function normalizeStoredRecord(raw: unknown): StoredUserBookmarkRecord | null {
  if (!isPlainObject(raw)) return null;
  if (!isNonEmptyString(raw.id)) return null;
  if (!isNonEmptyString(raw.name)) return null;
  if (typeof raw.description !== 'string') return null;
  if (
    !isNonEmptyString(raw.anchorZr) ||
    !isNonEmptyString(raw.anchorZi) ||
    !isNonEmptyString(raw.anchorCr) ||
    !isNonEmptyString(raw.anchorCi)
  ) {
    return null;
  }

  if (!isPlainObject(raw.zoomExp)) return null;
  const rawMantissa = raw.zoomExp.mantissa;
  const rawExp = raw.zoomExp.exp;
  if (!isFiniteNumber(rawMantissa) || rawMantissa <= 0 || !isFiniteNumber(rawExp)) {
    return null;
  }
  const zoomExp = normalizeFloatExp(rawMantissa, rawExp);
  if (zoomExp.mantissa <= 0) return null;

  if (
    !isFiniteNumber(raw.sliceAngle) ||
    !isFiniteNumber(raw.exponent) ||
    !isFiniteNumber(raw.roll) ||
    !isFiniteNumber(raw.createdAt)
  ) {
    return null;
  }

  if (raw.projectionMode !== 'planar' && raw.projectionMode !== 'expmap') {
    return null;
  }

  const thumbnailBlob =
    raw.thumbnailBlob === null || raw.thumbnailBlob === undefined
      ? null
      : isBlobLike(raw.thumbnailBlob)
        ? raw.thumbnailBlob
        : null;

  return {
    id: raw.id,
    name: raw.name,
    description: raw.description,
    anchorZr: raw.anchorZr,
    anchorZi: raw.anchorZi,
    anchorCr: raw.anchorCr,
    anchorCi: raw.anchorCi,
    zoomExp,
    sliceAngle: raw.sliceAngle,
    exponent: raw.exponent,
    roll: raw.roll,
    projectionMode: raw.projectionMode,
    createdAt: raw.createdAt,
    thumbnailBlob,
  };
}

function sortRecordsNewestFirst(records: StoredUserBookmarkRecord[]): StoredUserBookmarkRecord[] {
  return records.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

function isIndexedDbAvailable(): boolean {
  try {
    return (
      typeof globalThis !== 'undefined' &&
      typeof globalThis.indexedDB !== 'undefined' &&
      globalThis.indexedDB !== null &&
      typeof globalThis.indexedDB.open === 'function'
    );
  } catch {
    return false;
  }
}

function switchToMemoryFallback(): void {
  useMemoryFallback = true;
  openPromise = null;
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore close errors during fallback transition.
    }
    cachedDb = null;
  }
}

async function openDatabase(): Promise<IDBDatabase | null> {
  if (useMemoryFallback || !isIndexedDbAvailable()) {
    useMemoryFallback = true;
    return null;
  }
  if (cachedDb) {
    return cachedDb;
  }
  if (openPromise) {
    return openPromise;
  }

  openPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = globalThis.indexedDB.open(BOOKMARK_DB_NAME, BOOKMARK_DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(BOOKMARK_STORE_NAME)) {
          const store = db.createObjectStore(BOOKMARK_STORE_NAME, { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        if (useMemoryFallback) {
          try {
            db.close();
          } catch {
            // Ignore close errors if already fallen back to memory.
          }
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close errors on version change.
          }
          if (cachedDb === db) {
            cachedDb = null;
          }
          openPromise = null;
        };
        cachedDb = db;
        resolve(db);
      };

      request.onerror = () => {
        switchToMemoryFallback();
        resolve(null);
      };

      request.onblocked = () => {
        switchToMemoryFallback();
        resolve(null);
      };
    } catch {
      switchToMemoryFallback();
      resolve(null);
    }
  });

  return openPromise;
}

function runIdbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function awaitTransactionComplete(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function listMemoryRecords(): StoredUserBookmarkRecord[] {
  const valid: StoredUserBookmarkRecord[] = [];
  for (const record of memoryStore.values()) {
    const normalized = normalizeStoredRecord(record);
    if (normalized) {
      valid.push(normalized);
    }
  }
  return sortRecordsNewestFirst(valid);
}

export function getStorageMode(): BookmarkStorageMode {
  if (useMemoryFallback || !isIndexedDbAvailable()) {
    return 'memory';
  }
  return 'indexeddb';
}

export async function listBookmarks(): Promise<StoredUserBookmarkRecord[]> {
  const db = await openDatabase();
  if (!db) {
    return listMemoryRecords();
  }

  try {
    const tx = db.transaction(BOOKMARK_STORE_NAME, 'readonly');
    const store = tx.objectStore(BOOKMARK_STORE_NAME);
    const rawRecords = await runIdbRequest<unknown[]>(store.getAll());
    const valid: StoredUserBookmarkRecord[] = [];
    if (Array.isArray(rawRecords)) {
      for (const raw of rawRecords) {
        const normalized = normalizeStoredRecord(raw);
        if (normalized) {
          valid.push(normalized);
        }
      }
    }
    return sortRecordsNewestFirst(valid);
  } catch {
    switchToMemoryFallback();
    return listMemoryRecords();
  }
}

export async function putBookmark(record: StoredUserBookmarkRecord): Promise<void> {
  const normalized = normalizeStoredRecord(record);
  if (!normalized) {
    throw new Error('Invalid bookmark record');
  }

  const db = await openDatabase();
  if (!db) {
    memoryStore.set(normalized.id, normalized);
    return;
  }

  try {
    const tx = db.transaction(BOOKMARK_STORE_NAME, 'readwrite');
    const store = tx.objectStore(BOOKMARK_STORE_NAME);
    const putReq = store.put(normalized);
    await Promise.all([runIdbRequest(putReq), awaitTransactionComplete(tx)]);
  } catch {
    switchToMemoryFallback();
    memoryStore.set(normalized.id, normalized);
  }
}

export async function updateBookmarkMetadata(
  id: string,
  patch: BookmarkMetadataPatch,
): Promise<StoredUserBookmarkRecord | null> {
  if (!isNonEmptyString(patch.name) || typeof patch.description !== 'string') {
    throw new Error('Invalid bookmark metadata patch');
  }

  const db = await openDatabase();
  if (!db) {
    const existing = memoryStore.get(id);
    if (!existing) return null;
    const updated: StoredUserBookmarkRecord = {
      ...existing,
      name: patch.name,
      description: patch.description,
    };
    memoryStore.set(id, updated);
    return updated;
  }

  try {
    const tx = db.transaction(BOOKMARK_STORE_NAME, 'readwrite');
    const store = tx.objectStore(BOOKMARK_STORE_NAME);
    const rawExisting = await runIdbRequest<unknown>(store.get(id));
    const existing = normalizeStoredRecord(rawExisting);
    if (!existing) {
      return null;
    }
    const updated: StoredUserBookmarkRecord = {
      ...existing,
      name: patch.name,
      description: patch.description,
    };
    const putReq = store.put(updated);
    await Promise.all([runIdbRequest(putReq), awaitTransactionComplete(tx)]);
    return updated;
  } catch {
    switchToMemoryFallback();
    const existing = memoryStore.get(id);
    if (!existing) return null;
    const updated: StoredUserBookmarkRecord = {
      ...existing,
      name: patch.name,
      description: patch.description,
    };
    memoryStore.set(id, updated);
    return updated;
  }
}

export async function deleteBookmark(id: string): Promise<void> {
  const db = await openDatabase();
  if (!db) {
    memoryStore.delete(id);
    return;
  }

  try {
    const tx = db.transaction(BOOKMARK_STORE_NAME, 'readwrite');
    const store = tx.objectStore(BOOKMARK_STORE_NAME);
    const delReq = store.delete(id);
    await Promise.all([runIdbRequest(delReq), awaitTransactionComplete(tx)]);
  } catch {
    switchToMemoryFallback();
    memoryStore.delete(id);
  }
}

export function resetStorageForTests(): void {
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {
      // Ignore close errors during test teardown.
    }
    cachedDb = null;
  }
  openPromise = null;
  useMemoryFallback = false;
  memoryStore.clear();
}
