import { isSignal } from '@angular/core';
import { QueryKey } from './query-types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function hashQueryKey(queryKey: QueryKey | any[]): string {
  const key = Array.isArray(queryKey) ? queryKey : queryKey.key;
  return JSON.stringify(key, (_, part) => {
    const value = isSignal(part) ? part() : part;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.keys(value)
        .sort()
        .reduce(
          (sorted, key) => {
            sorted[key] = (value as Record<string, unknown>)[key];
            return sorted;
          },
          {} as Record<string, unknown>,
        );
    }
    return value;
  });
}

export function hasSignalInKey(queryKey: QueryKey | unknown[]): boolean {
  let hasSignal = false;
  JSON.stringify(
    Array.isArray(queryKey) ? queryKey : queryKey.key,
    (_, part) => {
      if (isSignal(part)) {
        hasSignal = true;
        return undefined;
      }
      return part;
    },
  );
  return hasSignal;
}

const MAX_COMPARE_DEPTH = 20;

export function isSameValue(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    !a ||
    !b ||
    depth > MAX_COMPARE_DEPTH
  ) {
    return false;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }

  const prototype = Object.getPrototypeOf(a);
  const isPlain =
    Array.isArray(a) || prototype === Object.prototype || prototype === null;
  if (!isPlain || prototype !== Object.getPrototypeOf(b)) {
    return false;
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        isSameValue(left[key], right[key], depth + 1),
    )
  );
}

export function isQueryKeyEqual(
  a: QueryKey | unknown[],
  b: QueryKey | unknown[],
): boolean {
  const keyA = Array.isArray(a) ? a : a.key;
  const keyB = Array.isArray(b) ? b : b.key;

  if (keyA.length !== keyB.length) return false;

  for (let i = 0; i < keyA.length; i++) {
    if (keyA[i] !== keyB[i]) return false;
  }

  return true;
}

export function createQueryKey(key: string | string[]): QueryKey {
  const keyArray = Array.isArray(key) ? key : [key];
  return { key: keyArray };
}
