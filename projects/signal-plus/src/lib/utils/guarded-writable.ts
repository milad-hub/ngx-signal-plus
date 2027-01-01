import { Signal, untracked, WritableSignal } from '@angular/core';
import { cloneValue } from './values';

type MutableSignal<T> = WritableSignal<T> & {
  mutate?: (change: (value: T) => void) => void;
};

export function guardWritable<T>(
  cell: Signal<T>,
  write: (value: T) => void,
  readLatest: () => T = cell,
): WritableSignal<T> {
  const guarded = (() => cell()) as MutableSignal<T>;
  Object.getOwnPropertySymbols(cell).forEach((key) =>
    Object.defineProperty(guarded, key, { value: Reflect.get(cell, key) }),
  );
  guarded.set = write;
  guarded.update = (change) => write(change(untracked(readLatest)));
  guarded.asReadonly = () =>
    (cell as Partial<WritableSignal<T>>).asReadonly?.() ?? cell;
  if ('mutate' in cell) {
    guarded.mutate = (change) => {
      const next = cloneValue(untracked(readLatest));
      change(next);
      write(next);
    };
  }
  return guarded;
}
