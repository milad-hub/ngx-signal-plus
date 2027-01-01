import {
  computed,
  effect,
  EffectRef,
  inject,
  Injector,
  signal,
  untracked,
} from '@angular/core';
import { SpErrorCode } from '../models/errors.model';
import { ReadonlySignalPlus } from '../models/signal-plus.model';
import { spCreateError } from './errors';
import { guardWritable } from './guarded-writable';
import {
  isBrowser,
  safeLocalStorageGet,
  safeLocalStorageSet,
} from './platform';
import { isEqual } from './values';

interface DerivedValue<T> {
  value: T;
}

interface ComputedRecord<T> {
  source: DerivedValue<T>;
  value: T;
  previous: T;
  history: T[];
  redo: T[];
}

/**
 * Options for configuring a computed signal.
 */
export interface SpComputedOptions<T> {
  persist?: string;
  historySize?: number;
  validate?: (value: T) => boolean | string;
  transform?: (value: T) => T;
}

/**
 * Creates an enhanced computed signal that supports persistence, history, and validation.
 *
 * Unlike Angular's built-in `computed()`, `spComputed` returns a read-only SignalPlus shape
 * that allows persistence, history tracking, and validation for derived values.
 *
 * @template T - The type of the computed value
 * @param fn - A function that computes the value from source signals
 * @param options - Configuration options for persistence, history, and validation
 * @returns An enhanced signal with reactive updates from the computation
 *
 * @example
 * ```typescript
 * const firstName = signal('John');
 * const lastName = signal('Doe');
 *
 * const fullName = spComputed(
 *   () => `${firstName()} ${lastName()}`,
 *   { persist: 'user-fullname', historySize: 5 }
 * );
 *
 * fullName.value; // 'John Doe'
 * firstName.set('Jane');
 * fullName.value; // 'Jane Doe'
 * fullName.undo();
 * fullName.value; // 'John Doe'
 * ```
 */
export function spComputed<T>(
  fn: () => T,
  options: SpComputedOptions<T> = {},
): ReadonlySignalPlus<T> {
  const { persist, historySize = 10, validate, transform } = options;
  const injector = inject(Injector);

  const source = computed<DerivedValue<T>>(
    () => {
      const value = fn();
      return { value: transform ? transform(value) : value };
    },
    { equal: (a, b) => isEqual(a.value, b.value) },
  );
  const initialSource = untracked(source);
  const storedInitialValue: T = initialSource.value;
  const recorded = signal<ComputedRecord<T>>(
    {
      source: initialSource,
      value: storedInitialValue,
      previous: storedInitialValue,
      history: [storedInitialValue],
      redo: [],
    },
    { equal: Object.is },
  );
  const destroyed = signal(false);

  const current = computed<ComputedRecord<T>>(
    () => {
      const record = recorded();
      if (destroyed()) {
        return record;
      }
      const live = source();
      if (record.source === live) {
        return record;
      }
      if (isEqual(record.value, live.value)) {
        return { ...record, source: live };
      }
      return {
        source: live,
        value: live.value,
        previous: record.value,
        history: [...record.history, live.value].slice(
          -Math.max(historySize, 1),
        ),
        redo: [],
      };
    },
    { equal: Object.is },
  );
  const valueSignal = computed(() => current().value, { equal: Object.is });

  let persisted =
    (persist && isBrowser() && safeLocalStorageGet(persist)) ||
    JSON.stringify(storedInitialValue);

  const save = (record: ComputedRecord<T>): void => {
    recorded.set(record);
    if (!persist || !isBrowser()) {
      return;
    }
    const serialized = JSON.stringify(record.value);
    if (serialized !== persisted) {
      persisted = serialized;
      safeLocalStorageSet(persist, serialized);
    }
  };

  const effects = new Set<EffectRef>([
    effect(() => {
      const record = current();
      untracked(() => save(record));
    }),
  ]);

  const undo = (): void => {
    const record = untracked(current);
    if (record.history.length <= 1) return;

    const history = record.history.slice(0, -1);
    save({
      source: record.source,
      value: history[history.length - 1],
      previous: record.value,
      history,
      redo: [...record.redo, record.value],
    });
  };

  const redo = (): void => {
    const record = untracked(current);
    if (record.redo.length === 0) return;

    const value = record.redo[record.redo.length - 1];
    save({
      source: record.source,
      value,
      previous: record.value,
      history: [...record.history, value],
      redo: record.redo.slice(0, -1),
    });
  };

  const getValidationErrors = (value: T): string[] => {
    if (!validate) {
      return [];
    }

    const result = validate(value);
    if (result === true) {
      return [];
    }

    return typeof result === 'string' ? [result] : ['Validation failed'];
  };

  const errors = computed(() => getValidationErrors(valueSignal()));
  const rejectWrite = (): never => {
    throw spCreateError(SpErrorCode.SRC_001, {
      currentValue: untracked(valueSignal),
    });
  };

  return {
    get value() {
      return valueSignal();
    },
    get previousValue() {
      return untracked(current).previous;
    },
    get initialValue() {
      return storedInitialValue;
    },
    signal: valueSignal,
    writable: guardWritable(valueSignal, rejectWrite),
    validate: () => errors().length === 0,
    isValid: computed(() => errors().length === 0),
    errors,
    isValidating: computed(() => false),
    asyncErrors: computed(() => []),
    isDirty: computed(() => !isEqual(valueSignal(), storedInitialValue)),
    hasChanged: computed(() => !isEqual(valueSignal(), current().previous)),
    history: computed(() => current().history),
    undo,
    redo,
    subscribe: (callback: (value: T) => void) => {
      if (untracked(destroyed)) {
        return () => undefined;
      }
      const effectRef = effect(
        () => {
          const value = valueSignal();
          untracked(() => callback(value));
        },
        { injector },
      );
      effects.add(effectRef);
      return () => {
        effects.delete(effectRef);
        effectRef.destroy();
      };
    },
    destroy: () => {
      const record = untracked(current);
      destroyed.set(true);
      recorded.set({ ...record, history: [], redo: [] });
      effects.forEach((effectRef) => effectRef.destroy());
      effects.clear();
    },
  };
}
