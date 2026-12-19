import { floatExpEquals, type FloatExp } from '../../util/floatExp';
import type { ProjectionMode } from './viewportStore';

export const DEFAULT_HISTORY_LIMIT = 50;

export interface ViewportHistoryEntry {
  readonly anchorZr: string;
  readonly anchorZi: string;
  readonly anchorCr: string;
  readonly anchorCi: string;
  readonly deltaZr: number;
  readonly deltaZi: number;
  readonly deltaCr: number;
  readonly deltaCi: number;
  readonly panOffsetX: FloatExp;
  readonly panOffsetY: FloatExp;
  readonly zoomExp: FloatExp;
  readonly sliceAngle: number;
  readonly exponent: number;
  readonly roll: number;
  readonly projectionMode: ProjectionMode;
}

function cloneEntry(entry: ViewportHistoryEntry): ViewportHistoryEntry {
  return {
    anchorZr: entry.anchorZr,
    anchorZi: entry.anchorZi,
    anchorCr: entry.anchorCr,
    anchorCi: entry.anchorCi,
    deltaZr: entry.deltaZr,
    deltaZi: entry.deltaZi,
    deltaCr: entry.deltaCr,
    deltaCi: entry.deltaCi,
    panOffsetX: { mantissa: entry.panOffsetX.mantissa, exp: entry.panOffsetX.exp },
    panOffsetY: { mantissa: entry.panOffsetY.mantissa, exp: entry.panOffsetY.exp },
    zoomExp: { mantissa: entry.zoomExp.mantissa, exp: entry.zoomExp.exp },
    sliceAngle: entry.sliceAngle,
    exponent: entry.exponent,
    roll: entry.roll,
    projectionMode: entry.projectionMode,
  };
}

export function areHistoryEntriesEqual(a: ViewportHistoryEntry, b: ViewportHistoryEntry): boolean {
  return (
    a.anchorZr === b.anchorZr &&
    a.anchorZi === b.anchorZi &&
    a.anchorCr === b.anchorCr &&
    a.anchorCi === b.anchorCi &&
    a.deltaZr === b.deltaZr &&
    a.deltaZi === b.deltaZi &&
    a.deltaCr === b.deltaCr &&
    a.deltaCi === b.deltaCi &&
    floatExpEquals(a.panOffsetX, b.panOffsetX) &&
    floatExpEquals(a.panOffsetY, b.panOffsetY) &&
    floatExpEquals(a.zoomExp, b.zoomExp) &&
    a.sliceAngle === b.sliceAngle &&
    a.exponent === b.exponent &&
    a.roll === b.roll &&
    a.projectionMode === b.projectionMode
  );
}

/**
 * Pure in-memory bounded navigation history stack for viewport snapshots.
 */
export class NavigationHistory {
  private entries: ViewportHistoryEntry[];
  private index: number;
  private readonly maxEntries: number;

  constructor(initial: ViewportHistoryEntry, maxEntries = DEFAULT_HISTORY_LIMIT) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
    this.entries = [cloneEntry(initial)];
    this.index = 0;
  }

  get canGoBack(): boolean {
    return this.index > 0;
  }

  get canGoForward(): boolean {
    return this.index < this.entries.length - 1;
  }

  get length(): number {
    return this.entries.length;
  }

  current(): ViewportHistoryEntry {
    return this.entries[this.index];
  }

  /**
   * Appends a new snapshot. Deduplicates consecutive identical entries,
   * truncates any forward branch, and evicts the oldest entry past `maxEntries`.
   * Returns `true` if a new entry was pushed.
   */
  push(entry: ViewportHistoryEntry): boolean {
    if (areHistoryEntriesEqual(this.entries[this.index], entry)) {
      return false;
    }

    if (this.index < this.entries.length - 1) {
      this.entries.length = this.index + 1;
    }

    this.entries.push(cloneEntry(entry));
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
    this.index = this.entries.length - 1;
    return true;
  }

  back(): ViewportHistoryEntry | null {
    if (!this.canGoBack) return null;
    this.index -= 1;
    return this.entries[this.index];
  }

  forward(): ViewportHistoryEntry | null {
    if (!this.canGoForward) return null;
    this.index += 1;
    return this.entries[this.index];
  }

  reset(entry: ViewportHistoryEntry): void {
    this.entries = [cloneEntry(entry)];
    this.index = 0;
  }

  matchesCurrent(entry: ViewportHistoryEntry): boolean {
    return areHistoryEntriesEqual(this.entries[this.index], entry);
  }

  replaceCurrent(entry: ViewportHistoryEntry): void {
    this.entries[this.index] = cloneEntry(entry);
  }
}
