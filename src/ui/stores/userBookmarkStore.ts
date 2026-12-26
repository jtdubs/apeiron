import { createStore } from 'zustand/vanilla';
import {
  type BookmarkStorageMode,
  type StoredUserBookmarkRecord,
  deleteBookmark as deleteStoredBookmark,
  getStorageMode,
  listBookmarks,
  putBookmark,
  resetStorageForTests,
  updateBookmarkMetadata,
} from '../../util/bookmarkStorage';
import { type FloatExp, normalizeFloatExp } from '../../util/floatExp';
import type { ProjectionMode } from './viewportStore';
import {
  type UserBookmarkPreset,
  buildUserBookmarkTags,
  classifyFractalFamily,
  formatBookmarkZoomLabel,
} from '../presets/deepZoomPresets';

export interface CreateUserBookmarkInput {
  id?: string;
  name: string;
  description?: string;
  anchorZr: string;
  anchorZi: string;
  anchorCr: string;
  anchorCi: string;
  zoomExp: FloatExp;
  sliceAngle: number;
  exponent: number;
  roll: number;
  projectionMode: ProjectionMode;
  thumbnailBlob: Blob | null;
  createdAt?: number;
}

export interface UpdateUserBookmarkInput {
  name: string;
  description: string;
}

export interface DeleteUserBookmarkOptions {
  deferRevoke?: boolean;
}

export interface DeletedBookmarkHandle {
  record: StoredUserBookmarkRecord;
  preset: UserBookmarkPreset;
  finalizeRevoke: () => void;
}

export interface UserBookmarkStoreState {
  bookmarks: UserBookmarkPreset[];
  isHydrated: boolean;
  storageMode: BookmarkStorageMode;
  hydrate: () => Promise<void>;
  addBookmark: (input: CreateUserBookmarkInput) => Promise<UserBookmarkPreset>;
  updateBookmark: (
    id: string,
    patch: UpdateUserBookmarkInput,
  ) => Promise<UserBookmarkPreset | null>;
  deleteBookmark: (
    id: string,
    options?: DeleteUserBookmarkOptions,
  ) => Promise<DeletedBookmarkHandle | null>;
  restoreBookmark: (record: StoredUserBookmarkRecord) => Promise<UserBookmarkPreset>;
  resetForTests: () => void;
}

const recordsById = new Map<string, StoredUserBookmarkRecord>();
const objectUrlsById = new Map<string, string>();
const deferredRevokeUrlsById = new Map<string, Set<string>>();
let hydrationPromise: Promise<void> | null = null;

function revokeDeferredUrlsForId(id: string): void {
  const urls = deferredRevokeUrlsById.get(id);
  if (!urls) return;
  for (const url of urls) {
    revokeBlobObjectUrl(url);
  }
  deferredRevokeUrlsById.delete(id);
}

function createBookmarkId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `user-${crypto.randomUUID()}`;
  }
  return `user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function createBlobObjectUrl(blob: Blob | null): string | undefined {
  if (!blob) return undefined;
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    return URL.createObjectURL(blob);
  }
  return undefined;
}

function revokeBlobObjectUrl(url: string | undefined): void {
  if (!url) return;
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

function sortPresetsNewestFirst(presets: UserBookmarkPreset[]): UserBookmarkPreset[] {
  return [...presets].sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

function recordToPreset(
  record: StoredUserBookmarkRecord,
  thumbnailUrl: string | undefined,
): UserBookmarkPreset {
  const normalizedZoom = normalizeFloatExp(record.zoomExp.mantissa, record.zoomExp.exp);
  return {
    id: record.id,
    name: record.name,
    fractalFamily: classifyFractalFamily(record.sliceAngle, record.exponent),
    tags: buildUserBookmarkTags(normalizedZoom),
    source: 'user',
    zoomLabel: formatBookmarkZoomLabel(normalizedZoom),
    description: record.description,
    anchorZr: record.anchorZr,
    anchorZi: record.anchorZi,
    anchorCr: record.anchorCr,
    anchorCi: record.anchorCi,
    zoomExp: normalizedZoom,
    sliceAngle: record.sliceAngle,
    exponent: record.exponent,
    roll: record.roll,
    projectionMode: record.projectionMode,
    createdAt: record.createdAt,
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
  };
}

function upsertActiveRecord(record: StoredUserBookmarkRecord): UserBookmarkPreset {
  const prevUrl = objectUrlsById.get(record.id);
  if (prevUrl) {
    revokeBlobObjectUrl(prevUrl);
    objectUrlsById.delete(record.id);
  }

  const nextUrl = createBlobObjectUrl(record.thumbnailBlob);
  if (nextUrl) {
    objectUrlsById.set(record.id, nextUrl);
  }
  recordsById.set(record.id, record);
  return recordToPreset(record, nextUrl);
}

export const userBookmarkStore = createStore<UserBookmarkStoreState>((set, get) => ({
  bookmarks: [],
  isHydrated: false,
  storageMode: getStorageMode(),

  hydrate: async () => {
    if (get().isHydrated) {
      return;
    }
    if (hydrationPromise) {
      return hydrationPromise;
    }

    hydrationPromise = (async () => {
      const records = await listBookmarks();

      for (const url of objectUrlsById.values()) {
        revokeBlobObjectUrl(url);
      }
      objectUrlsById.clear();
      recordsById.clear();

      const presets = records.map((record) => upsertActiveRecord(record));
      set({
        bookmarks: sortPresetsNewestFirst(presets),
        isHydrated: true,
        storageMode: getStorageMode(),
      });
    })();

    try {
      await hydrationPromise;
    } finally {
      hydrationPromise = null;
    }
  },

  addBookmark: async (input) => {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      throw new Error('Bookmark name cannot be empty');
    }
    if (hydrationPromise) {
      await hydrationPromise;
    }

    const record: StoredUserBookmarkRecord = {
      id: input.id ?? createBookmarkId(),
      name: trimmedName,
      description: (input.description ?? '').trim(),
      anchorZr: input.anchorZr,
      anchorZi: input.anchorZi,
      anchorCr: input.anchorCr,
      anchorCi: input.anchorCi,
      zoomExp: normalizeFloatExp(input.zoomExp.mantissa, input.zoomExp.exp),
      sliceAngle: input.sliceAngle,
      exponent: input.exponent,
      roll: input.roll,
      projectionMode: input.projectionMode,
      createdAt: input.createdAt ?? Date.now(),
      thumbnailBlob: input.thumbnailBlob,
    };

    await putBookmark(record);
    const preset = upsertActiveRecord(record);

    set((state) => ({
      bookmarks: sortPresetsNewestFirst([
        ...state.bookmarks.filter((b) => b.id !== preset.id),
        preset,
      ]),
      storageMode: getStorageMode(),
    }));

    return preset;
  },

  updateBookmark: async (id, patch) => {
    const trimmedName = patch.name.trim();
    if (!trimmedName) {
      throw new Error('Bookmark name cannot be empty');
    }
    if (hydrationPromise) {
      await hydrationPromise;
    }
    const trimmedDescription = patch.description.trim();

    const updatedRecord = await updateBookmarkMetadata(id, {
      name: trimmedName,
      description: trimmedDescription,
    });
    if (!updatedRecord) {
      return null;
    }

    recordsById.set(id, updatedRecord);
    const existingUrl = objectUrlsById.get(id);
    const updatedPreset = recordToPreset(updatedRecord, existingUrl);

    set((state) => ({
      bookmarks: sortPresetsNewestFirst(
        state.bookmarks.map((b) => (b.id === id ? updatedPreset : b)),
      ),
      storageMode: getStorageMode(),
    }));

    return updatedPreset;
  },

  deleteBookmark: async (id, options) => {
    if (hydrationPromise) {
      await hydrationPromise;
    }
    const existingPreset = get().bookmarks.find((b) => b.id === id);
    const existingRecord = recordsById.get(id);
    if (!existingPreset || !existingRecord) {
      return null;
    }

    await deleteStoredBookmark(id);
    recordsById.delete(id);

    const existingUrl = objectUrlsById.get(id);
    objectUrlsById.delete(id);

    let finalizeRevoke = (): void => {};
    if (options?.deferRevoke) {
      if (existingUrl) {
        let deferred = deferredRevokeUrlsById.get(id);
        if (!deferred) {
          deferred = new Set<string>();
          deferredRevokeUrlsById.set(id, deferred);
        }
        deferred.add(existingUrl);
      }
      let finalized = false;
      finalizeRevoke = () => {
        if (finalized) return;
        finalized = true;
        if (existingUrl) {
          const deferred = deferredRevokeUrlsById.get(id);
          if (deferred && deferred.has(existingUrl)) {
            deferred.delete(existingUrl);
            if (deferred.size === 0) {
              deferredRevokeUrlsById.delete(id);
            }
            revokeBlobObjectUrl(existingUrl);
          }
        }
      };
    } else if (existingUrl) {
      revokeBlobObjectUrl(existingUrl);
    }

    set((state) => ({
      bookmarks: state.bookmarks.filter((b) => b.id !== id),
      storageMode: getStorageMode(),
    }));

    return {
      record: existingRecord,
      preset: existingPreset,
      finalizeRevoke,
    };
  },

  restoreBookmark: async (record) => {
    if (hydrationPromise) {
      await hydrationPromise;
    }
    const normalized: StoredUserBookmarkRecord = {
      ...record,
      zoomExp: normalizeFloatExp(record.zoomExp.mantissa, record.zoomExp.exp),
    };
    await putBookmark(normalized);
    revokeDeferredUrlsForId(normalized.id);
    const preset = upsertActiveRecord(normalized);

    set((state) => ({
      bookmarks: sortPresetsNewestFirst([
        ...state.bookmarks.filter((b) => b.id !== preset.id),
        preset,
      ]),
      storageMode: getStorageMode(),
    }));

    return preset;
  },

  resetForTests: () => {
    for (const url of objectUrlsById.values()) {
      revokeBlobObjectUrl(url);
    }
    for (const urls of deferredRevokeUrlsById.values()) {
      for (const url of urls) {
        revokeBlobObjectUrl(url);
      }
    }
    objectUrlsById.clear();
    deferredRevokeUrlsById.clear();
    recordsById.clear();
    hydrationPromise = null;
    resetStorageForTests();
    set({
      bookmarks: [],
      isHydrated: false,
      storageMode: getStorageMode(),
    });
  },
}));
