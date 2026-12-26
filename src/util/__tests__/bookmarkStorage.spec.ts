import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BOOKMARK_DB_NAME,
  BOOKMARK_DB_VERSION,
  BOOKMARK_STORE_NAME,
  type StoredUserBookmarkRecord,
  deleteBookmark,
  getStorageMode,
  listBookmarks,
  putBookmark,
  resetStorageForTests,
  updateBookmarkMetadata,
} from '../bookmarkStorage';
import { floatExpFromNumber, floatExpFromPowerOf10 } from '../floatExp';

function makeRecord(overrides: Partial<StoredUserBookmarkRecord> = {}): StoredUserBookmarkRecord {
  return {
    id: overrides.id ?? 'user-1',
    name: overrides.name ?? 'Test Bookmark',
    description: overrides.description ?? 'A test description',
    anchorZr: overrides.anchorZr ?? '0.0',
    anchorZi: overrides.anchorZi ?? '0.0',
    anchorCr: overrides.anchorCr ?? '-0.75',
    anchorCi: overrides.anchorCi ?? '0.1',
    zoomExp: overrides.zoomExp ?? floatExpFromNumber(1.5),
    sliceAngle: overrides.sliceAngle ?? 0,
    exponent: overrides.exponent ?? 2,
    roll: overrides.roll ?? 0,
    projectionMode: overrides.projectionMode ?? 'planar',
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    thumbnailBlob:
      overrides.thumbnailBlob !== undefined
        ? overrides.thumbnailBlob
        : new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/webp' }),
  };
}

interface MockIdbState {
  records: Map<string, unknown>;
  createdStores: Array<{ name: string; options: IDBObjectStoreParameters | undefined }>;
  createdIndexes: Array<{ name: string; keyPath: string | string[] }>;
  closeCount: number;
  openCalls: Array<{ name: string; version: number | undefined }>;
}

function createMockIndexedDB(): { indexedDB: IDBFactory; state: MockIdbState } {
  const state: MockIdbState = {
    records: new Map(),
    createdStores: [],
    createdIndexes: [],
    closeCount: 0,
    openCalls: [],
  };

  function makeRequest<T>(executor: () => T): IDBRequest<T> {
    const req = {
      result: undefined as T,
      error: null as DOMException | null,
      onsuccess: null as ((this: IDBRequest<T>, ev: Event) => unknown) | null,
      onerror: null as ((this: IDBRequest<T>, ev: Event) => unknown) | null,
    } as unknown as IDBRequest<T>;

    queueMicrotask(() => {
      try {
        (req as unknown as { result: T }).result = executor();
        req.onsuccess?.call(req, new Event('success'));
      } catch (err) {
        (req as unknown as { error: Error }).error =
          err instanceof Error ? err : new Error(String(err));
        req.onerror?.call(req, new Event('error'));
      }
    });

    return req;
  }

  const mockDb = {
    objectStoreNames: {
      contains: (name: string) => state.createdStores.some((s) => s.name === name),
    },
    onversionchange: null as ((this: IDBDatabase, ev: IDBVersionChangeEvent) => unknown) | null,
    createObjectStore: (name: string, options?: IDBObjectStoreParameters) => {
      state.createdStores.push({ name, options });
      return {
        createIndex: (indexName: string, keyPath: string | string[]) => {
          state.createdIndexes.push({ name: indexName, keyPath });
          return {};
        },
      };
    },
    close: () => {
      state.closeCount += 1;
    },
    transaction: () => {
      const tx = {
        error: null as DOMException | null,
        oncomplete: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
        onerror: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
        onabort: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
        objectStore: () => ({
          getAll: () => makeRequest(() => Array.from(state.records.values())),
          get: (id: string) => makeRequest(() => state.records.get(id)),
          put: (value: { id: string }) => {
            const req = makeRequest(() => {
              state.records.set(value.id, value);
              return value.id;
            });
            queueMicrotask(() => {
              queueMicrotask(() => {
                tx.oncomplete?.call(tx as unknown as IDBTransaction, new Event('complete'));
              });
            });
            return req;
          },
          delete: (id: string) => {
            const req = makeRequest(() => {
              state.records.delete(id);
              return undefined;
            });
            queueMicrotask(() => {
              queueMicrotask(() => {
                tx.oncomplete?.call(tx as unknown as IDBTransaction, new Event('complete'));
              });
            });
            return req;
          },
        }),
      };
      return tx as unknown as IDBTransaction;
    },
  } as unknown as IDBDatabase;

  const indexedDB = {
    open: (name: string, version?: number) => {
      state.openCalls.push({ name, version });
      const req = {
        result: mockDb,
        error: null,
        onupgradeneeded: null as
          ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null,
        onsuccess: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
        onerror: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
        onblocked: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
      } as unknown as IDBOpenDBRequest;

      queueMicrotask(() => {
        if (!state.createdStores.some((s) => s.name === BOOKMARK_STORE_NAME)) {
          req.onupgradeneeded?.call(req, new Event('upgradeneeded') as IDBVersionChangeEvent);
        }
        req.onsuccess?.call(req, new Event('success'));
      });

      return req;
    },
  } as unknown as IDBFactory;

  return { indexedDB, state };
}

describe('bookmarkStorage', () => {
  const originalIndexedDB = globalThis.indexedDB;

  beforeEach(() => {
    resetStorageForTests();
  });

  afterEach(() => {
    resetStorageForTests();
    Object.defineProperty(globalThis, 'indexedDB', {
      value: originalIndexedDB,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it('performs full CRUD and newest-first ordering over IndexedDB with schema v1', async () => {
    const mock = createMockIndexedDB();
    Object.defineProperty(globalThis, 'indexedDB', {
      value: mock.indexedDB,
      configurable: true,
      writable: true,
    });

    const older = makeRecord({ id: 'b-old', name: 'Older', createdAt: 1000 });
    const newer = makeRecord({
      id: 'b-new',
      name: 'Newer',
      createdAt: 2000,
      zoomExp: floatExpFromPowerOf10(-120, 3.5),
      thumbnailBlob: null,
    });

    await putBookmark(older);
    await putBookmark(newer);

    expect(getStorageMode()).toBe('indexeddb');
    expect(mock.state.openCalls).toEqual([
      { name: BOOKMARK_DB_NAME, version: BOOKMARK_DB_VERSION },
    ]);
    expect(mock.state.createdStores).toEqual([
      { name: BOOKMARK_STORE_NAME, options: { keyPath: 'id' } },
    ]);
    expect(mock.state.createdIndexes).toEqual([{ name: 'createdAt', keyPath: 'createdAt' }]);

    const listed = await listBookmarks();
    expect(listed.map((r) => r.id)).toEqual(['b-new', 'b-old']);
    expect(listed[0].thumbnailBlob).toBeNull();
    expect(listed[1].thumbnailBlob).toBeInstanceOf(Blob);

    const updated = await updateBookmarkMetadata('b-old', {
      name: 'Renamed Older',
      description: 'Updated description',
    });
    expect(updated?.name).toBe('Renamed Older');
    expect(updated?.description).toBe('Updated description');
    expect(updated?.anchorCr).toBe(older.anchorCr);

    expect(await updateBookmarkMetadata('non-existent', { name: 'X', description: '' })).toBeNull();

    await deleteBookmark('b-new');
    const afterDelete = await listBookmarks();
    expect(afterDelete.map((r) => r.id)).toEqual(['b-old']);
    expect(afterDelete[0].name).toBe('Renamed Older');

    resetStorageForTests();
    expect(mock.state.closeCount).toBe(1);
  });

  it('skips corrupt/malformed records when listing from IndexedDB', async () => {
    const mock = createMockIndexedDB();
    Object.defineProperty(globalThis, 'indexedDB', {
      value: mock.indexedDB,
      configurable: true,
      writable: true,
    });

    const valid = makeRecord({ id: 'valid-1', name: 'Valid One', createdAt: 5000 });
    const badThumb = makeRecord({ id: 'valid-2', name: 'Bad Thumb', createdAt: 4000 });
    mock.state.records.set('valid-1', valid);
    mock.state.records.set('valid-2', { ...badThumb, thumbnailBlob: 'not-a-blob' });
    mock.state.records.set('corrupt-null', null);
    mock.state.records.set('corrupt-missing-name', { ...valid, id: 'c1', name: '   ' });
    mock.state.records.set('corrupt-zoom', {
      ...valid,
      id: 'c2',
      zoomExp: { mantissa: 0, exp: 0 },
    });
    mock.state.records.set('corrupt-proj', { ...valid, id: 'c3', projectionMode: 'spherical' });

    const listed = await listBookmarks();
    expect(listed.map((r) => r.id)).toEqual(['valid-1', 'valid-2']);
    expect(listed[1].thumbnailBlob).toBeNull();
  });

  it('falls back cleanly to in-memory storage when indexedDB is unavailable', async () => {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: undefined,
      configurable: true,
      writable: true,
    });

    expect(getStorageMode()).toBe('memory');

    const rec1 = makeRecord({ id: 'mem-1', name: 'Memory 1', createdAt: 100 });
    const rec2 = makeRecord({ id: 'mem-2', name: 'Memory 2', createdAt: 200, thumbnailBlob: null });

    await putBookmark(rec1);
    await putBookmark(rec2);
    expect((await listBookmarks()).map((r) => r.id)).toEqual(['mem-2', 'mem-1']);

    const updated = await updateBookmarkMetadata('mem-1', {
      name: 'Mem 1 Edited',
      description: '',
    });
    expect(updated?.name).toBe('Mem 1 Edited');

    await deleteBookmark('mem-2');
    expect((await listBookmarks()).map((r) => r.id)).toEqual(['mem-1']);
  });

  it('falls back cleanly to in-memory storage when indexedDB.open throws or errors', async () => {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: {
        open: () => {
          throw new DOMException('Blocked in private mode', 'SecurityError');
        },
      } as unknown as IDBFactory,
      configurable: true,
      writable: true,
    });

    await putBookmark(makeRecord({ id: 'fallback-1', name: 'Fallback' }));
    expect(getStorageMode()).toBe('memory');
    expect((await listBookmarks()).map((r) => r.id)).toEqual(['fallback-1']);

    resetStorageForTests();

    Object.defineProperty(globalThis, 'indexedDB', {
      value: {
        open: () => {
          const req = {
            onerror: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
          } as unknown as IDBOpenDBRequest;
          queueMicrotask(() => {
            req.onerror?.call(req, new Event('error'));
          });
          return req;
        },
      } as unknown as IDBFactory,
      configurable: true,
      writable: true,
    });

    await putBookmark(makeRecord({ id: 'fallback-2', name: 'Fallback OnError' }));
    expect(getStorageMode()).toBe('memory');
    expect((await listBookmarks()).map((r) => r.id)).toEqual(['fallback-2']);
  });

  it('closes late-opening IndexedDB connections after onblocked and rejects blank metadata patches', async () => {
    const closeSpy = vi.fn();
    let triggerLateSuccess!: () => void;

    Object.defineProperty(globalThis, 'indexedDB', {
      value: {
        open: () => {
          const req = {
            result: { close: closeSpy } as unknown as IDBDatabase,
            onblocked: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
            onsuccess: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
          } as unknown as IDBOpenDBRequest;
          queueMicrotask(() => {
            req.onblocked?.call(req, new Event('blocked') as IDBVersionChangeEvent);
          });
          triggerLateSuccess = () => {
            req.onsuccess?.call(req, new Event('success'));
          };
          return req;
        },
      } as unknown as IDBFactory,
      configurable: true,
      writable: true,
    });

    await putBookmark(makeRecord({ id: 'blocked-1', name: 'Blocked Fallback' }));
    expect(getStorageMode()).toBe('memory');

    // Late onsuccess fires after fallback: DB handle must be closed immediately
    triggerLateSuccess();
    expect(closeSpy).toHaveBeenCalledTimes(1);

    await expect(
      updateBookmarkMetadata('blocked-1', { name: '   ', description: 'desc' }),
    ).rejects.toThrow('Invalid bookmark metadata patch');
  });
});
