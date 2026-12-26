import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { userBookmarkStore, type CreateUserBookmarkInput } from '../userBookmarkStore';
import { putBookmark, type StoredUserBookmarkRecord } from '../../../util/bookmarkStorage';
import { floatExpFromNumber, floatExpFromPowerOf10 } from '../../../util/floatExp';

function makeInput(overrides: Partial<CreateUserBookmarkInput> = {}): CreateUserBookmarkInput {
  return {
    id: overrides.id,
    name: overrides.name ?? 'Spiral Ridge',
    description: overrides.description ?? 'Deep spiral near Seahorse Valley',
    anchorZr: overrides.anchorZr ?? '0.0',
    anchorZi: overrides.anchorZi ?? '0.0',
    anchorCr: overrides.anchorCr ?? '-0.7436438870371587',
    anchorCi: overrides.anchorCi ?? '0.1318259042053119',
    zoomExp: overrides.zoomExp ?? floatExpFromPowerOf10(-14, 5.0),
    sliceAngle: overrides.sliceAngle ?? 0,
    exponent: overrides.exponent ?? 2,
    roll: overrides.roll ?? 0.25,
    projectionMode: overrides.projectionMode ?? 'planar',
    thumbnailBlob:
      overrides.thumbnailBlob !== undefined
        ? overrides.thumbnailBlob
        : new Blob([new Uint8Array([9, 8, 7])], { type: 'image/webp' }),
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
  };
}

describe('userBookmarkStore', () => {
  const originalIndexedDB = globalThis.indexedDB;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  let urlCounter = 0;
  let createObjectURLMock: ReturnType<typeof vi.fn>;
  let revokeObjectURLMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    urlCounter = 0;
    createObjectURLMock = vi.fn(() => {
      urlCounter += 1;
      return `blob:mock-${urlCounter}`;
    });
    revokeObjectURLMock = vi.fn();
    URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = revokeObjectURLMock as unknown as typeof URL.revokeObjectURL;
    userBookmarkStore.getState().resetForTests();
  });

  afterEach(() => {
    userBookmarkStore.getState().resetForTests();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
    Object.defineProperty(globalThis, 'indexedDB', {
      value: originalIndexedDB,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it('hydrates persisted bookmarks newest-first and is idempotent', async () => {
    const recOld: StoredUserBookmarkRecord = {
      id: 'persisted-old',
      name: 'Old Julia',
      description: '',
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.8',
      anchorCi: '0.156',
      zoomExp: floatExpFromNumber(1.5),
      sliceAngle: Math.PI / 2,
      exponent: 2,
      roll: 0,
      projectionMode: 'planar',
      createdAt: 1000,
      thumbnailBlob: null,
    };
    const recNew: StoredUserBookmarkRecord = {
      id: 'persisted-new',
      name: 'New Deep Zoom',
      description: 'Expmap dive',
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-2.0',
      anchorCi: '0.0',
      zoomExp: floatExpFromPowerOf10(-40, 1.0),
      sliceAngle: 0,
      exponent: 2,
      roll: 0.5,
      projectionMode: 'expmap',
      createdAt: 2000,
      thumbnailBlob: new Blob([new Uint8Array([1, 2])], { type: 'image/webp' }),
    };
    await putBookmark(recOld);
    await putBookmark(recNew);

    await Promise.all([
      userBookmarkStore.getState().hydrate(),
      userBookmarkStore.getState().hydrate(),
    ]);

    const state = userBookmarkStore.getState();
    expect(state.isHydrated).toBe(true);
    expect(state.storageMode).toBe('memory');
    expect(state.bookmarks.map((b) => b.id)).toEqual(['persisted-new', 'persisted-old']);
    expect(state.bookmarks[0].thumbnailUrl).toBe('blob:mock-1');
    expect(state.bookmarks[0].tags).toEqual(['saved', 'deep-zoom']);
    expect(state.bookmarks[0].fractalFamily).toBe('mandelbrot');
    expect(state.bookmarks[1].thumbnailUrl).toBeUndefined();
    expect(state.bookmarks[1].tags).toEqual(['saved']);
    expect(state.bookmarks[1].fractalFamily).toBe('julia');
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);

    // Calling hydrate again after hydration is a no-op
    await userBookmarkStore.getState().hydrate();
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);
  });

  it('adds, updates in place without revoking blob URL, and maintains newest-first order', async () => {
    const first = await userBookmarkStore
      .getState()
      .addBookmark(makeInput({ id: 'u-1', name: '  First Spot  ', createdAt: 1000 }));
    const second = await userBookmarkStore.getState().addBookmark(
      makeInput({
        id: 'u-2',
        name: 'Second Spot',
        description: '',
        createdAt: 2000,
        thumbnailBlob: null,
        zoomExp: floatExpFromNumber(0.5),
      }),
    );

    expect(first.name).toBe('First Spot');
    expect(first.thumbnailUrl).toBe('blob:mock-1');
    expect(second.thumbnailUrl).toBeUndefined();
    expect(userBookmarkStore.getState().bookmarks.map((b) => b.id)).toEqual(['u-2', 'u-1']);

    const updated = await userBookmarkStore.getState().updateBookmark('u-1', {
      name: '  Renamed Spot  ',
      description: '  New notes  ',
    });
    expect(updated?.name).toBe('Renamed Spot');
    expect(updated?.description).toBe('New notes');
    expect(updated?.thumbnailUrl).toBe('blob:mock-1');
    expect(revokeObjectURLMock).not.toHaveBeenCalled();
    expect(createObjectURLMock).toHaveBeenCalledTimes(1);

    expect(
      await userBookmarkStore.getState().updateBookmark('missing', { name: 'X', description: '' }),
    ).toBeNull();
    await expect(
      userBookmarkStore.getState().addBookmark(makeInput({ name: '   ' })),
    ).rejects.toThrow();
    await expect(
      userBookmarkStore.getState().updateBookmark('u-1', { name: '   ', description: '' }),
    ).rejects.toThrow();
  });

  it('revokes object URL immediately on delete by default, and defers revocation when requested', async () => {
    await userBookmarkStore
      .getState()
      .addBookmark(makeInput({ id: 'u-imm', name: 'Immediate Delete', createdAt: 1000 }));
    await userBookmarkStore
      .getState()
      .addBookmark(makeInput({ id: 'u-def', name: 'Deferred Delete', createdAt: 2000 }));

    const immHandle = await userBookmarkStore.getState().deleteBookmark('u-imm');
    expect(immHandle).not.toBeNull();
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-1');
    expect(userBookmarkStore.getState().bookmarks.map((b) => b.id)).toEqual(['u-def']);

    const defHandle = await userBookmarkStore
      .getState()
      .deleteBookmark('u-def', { deferRevoke: true });
    expect(defHandle).not.toBeNull();
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1);
    expect(userBookmarkStore.getState().bookmarks).toHaveLength(0);

    // Finalizing revokes once and is idempotent
    defHandle!.finalizeRevoke();
    defHandle!.finalizeRevoke();
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-2');
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(2);

    expect(await userBookmarkStore.getState().deleteBookmark('does-not-exist')).toBeNull();
  });

  it('restores a deleted bookmark cleanly with a fresh object URL and revokes the prior deferred URL', async () => {
    await userBookmarkStore
      .getState()
      .addBookmark(makeInput({ id: 'u-undo', name: 'Undoable', createdAt: 3000 }));

    const deleted = await userBookmarkStore
      .getState()
      .deleteBookmark('u-undo', { deferRevoke: true });
    expect(deleted).not.toBeNull();
    expect(userBookmarkStore.getState().bookmarks).toHaveLength(0);
    expect(revokeObjectURLMock).not.toHaveBeenCalled();

    const restored = await userBookmarkStore.getState().restoreBookmark(deleted!.record);
    expect(restored.id).toBe('u-undo');
    expect(restored.name).toBe('Undoable');
    expect(restored.thumbnailUrl).toBe('blob:mock-2');
    expect(userBookmarkStore.getState().bookmarks.map((b) => b.id)).toEqual(['u-undo']);

    // Restoring automatically revokes the prior deferred URL without touching the fresh one
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-1');
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1);
    expect(revokeObjectURLMock).not.toHaveBeenCalledWith('blob:mock-2');

    // Finalizing the old handle afterward is a safe no-op
    deleted!.finalizeRevoke();
    expect(revokeObjectURLMock).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent addBookmark behind an in-flight hydrate without clobbering or revoking', async () => {
    let releaseHydration!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseHydration = resolve;
    });

    const persistedRecord: StoredUserBookmarkRecord = {
      id: 'persisted-slow',
      name: 'Slow Persisted',
      description: '',
      anchorZr: '0.0',
      anchorZi: '0.0',
      anchorCr: '-0.5',
      anchorCi: '0.0',
      zoomExp: floatExpFromNumber(1.5),
      sliceAngle: 0,
      exponent: 2,
      roll: 0,
      projectionMode: 'planar',
      createdAt: 1000,
      thumbnailBlob: new Blob([new Uint8Array([1])], { type: 'image/webp' }),
    };

    const records = new Map<string, StoredUserBookmarkRecord>([
      [persistedRecord.id, persistedRecord],
    ]);
    const mockDb = {
      objectStoreNames: { contains: () => true },
      onversionchange: null,
      close: () => {},
      transaction: () => {
        const tx = {
          error: null,
          oncomplete: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
          onerror: null,
          onabort: null,
          objectStore: () => ({
            getAll: () => {
              const req = {
                result: [] as StoredUserBookmarkRecord[],
                error: null,
                onsuccess: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                onerror: null,
              } as unknown as IDBRequest<StoredUserBookmarkRecord[]>;
              void gate.then(() => {
                (req as unknown as { result: StoredUserBookmarkRecord[] }).result = Array.from(
                  records.values(),
                );
                req.onsuccess?.call(req, new Event('success'));
              });
              return req;
            },
            put: (value: StoredUserBookmarkRecord) => {
              const req = {
                result: value.id,
                error: null,
                onsuccess: null as ((this: IDBRequest, ev: Event) => unknown) | null,
                onerror: null,
              } as unknown as IDBRequest<IDBValidKey>;
              queueMicrotask(() => {
                records.set(value.id, value);
                req.onsuccess?.call(req, new Event('success'));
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

    Object.defineProperty(globalThis, 'indexedDB', {
      value: {
        open: () => {
          const req = {
            result: mockDb,
            error: null,
            onupgradeneeded: null,
            onsuccess: null as ((this: IDBOpenDBRequest, ev: Event) => unknown) | null,
            onerror: null,
            onblocked: null,
          } as unknown as IDBOpenDBRequest;
          queueMicrotask(() => {
            req.onsuccess?.call(req, new Event('success'));
          });
          return req;
        },
      } as unknown as IDBFactory,
      configurable: true,
      writable: true,
    });
    userBookmarkStore.getState().resetForTests();

    const hydratePromise = userBookmarkStore.getState().hydrate();
    const addPromise = userBookmarkStore
      .getState()
      .addBookmark(
        makeInput({ id: 'concurrent-new', name: 'Added During Hydrate', createdAt: 2000 }),
      );

    releaseHydration();
    const [, added] = await Promise.all([hydratePromise, addPromise]);

    const state = userBookmarkStore.getState();
    expect(state.isHydrated).toBe(true);
    expect(state.bookmarks.map((b) => b.id)).toEqual(['concurrent-new', 'persisted-slow']);
    expect(added.thumbnailUrl).toBeDefined();
    expect(revokeObjectURLMock).not.toHaveBeenCalledWith(added.thumbnailUrl);
  });

  it('handles missing URL.createObjectURL gracefully and revokes all URLs on resetForTests', async () => {
    URL.createObjectURL = undefined as unknown as typeof URL.createObjectURL;
    const preset = await userBookmarkStore
      .getState()
      .addBookmark(makeInput({ id: 'u-nourl', name: 'No ObjectURL' }));
    expect(preset.thumbnailUrl).toBeUndefined();

    URL.createObjectURL = createObjectURLMock as unknown as typeof URL.createObjectURL;
    await userBookmarkStore
      .getState()
      .addBookmark(makeInput({ id: 'u-active', name: 'Active', createdAt: 5000 }));
    await userBookmarkStore
      .getState()
      .addBookmark(makeInput({ id: 'u-deferred', name: 'Deferred', createdAt: 4000 }));
    await userBookmarkStore.getState().deleteBookmark('u-deferred', { deferRevoke: true });

    userBookmarkStore.getState().resetForTests();
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-1');
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:mock-2');
    expect(userBookmarkStore.getState().bookmarks).toEqual([]);
    expect(userBookmarkStore.getState().isHydrated).toBe(false);
  });
});
