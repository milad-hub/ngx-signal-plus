import {
  DestroyRef,
  EffectRef,
  Injector,
  Signal,
  WritableSignal,
  computed,
  effect,
  inject,
  isDevMode,
  signal,
  untracked,
} from '@angular/core';
import {
  AsyncValidator,
  BuilderOptions,
  ErrorHandler,
  SignalPlus,
  SignalTransactionSnapshot,
  Transform,
  Validator,
} from '../models/signal-plus.model';
import {
  isBrowser,
  safeAddEventListener,
  safeClearTimeout,
  safeLocalStorageGet,
  safeLocalStorageSet,
  safeSetTimeout,
} from '../utils/platform';
import {
  _recordDebugUpdate,
  _releaseDebugSignal,
  _trackDebugSignal,
} from '../utils/debug';
import { guardWritable } from '../utils/guarded-writable';
import { cloneValue, isEqual } from '../utils/values';
import {
  _releaseMonitoredSignal,
  _trackMonitoredSignal,
  spMonitor,
} from '../utils/monitor';
import { MiddlewareContext } from '../models/middleware.model';
import { SpMonitorOptions } from '../models/developer-experience.model';
import {
  _runMiddlewareRollback,
  spRunMiddleware,
  spRunMiddlewareError,
} from '../utils/middleware';
import { SignalPlusScope, _resolveScope } from './scope';
import {
  _deferBatchNotification,
  _deferTransactionPersistence,
  _trackTransactionWrite,
} from '../utils/transactions';
import { SpErrorCode } from '../models/errors.model';
import { spCreateError } from '../utils/errors';

const NO_ERRORS: string[] = [];
const UNSETTLED_INPUT_ERROR = 'Input has not been applied yet';

interface StoredHistory<T> {
  value: T;
  history: T[];
}

function isStoredHistory<T>(data: unknown): data is StoredHistory<T> {
  return (
    data !== null &&
    typeof data === 'object' &&
    Object.keys(data).length === 2 &&
    'value' in data &&
    'history' in data &&
    Array.isArray(data.history)
  );
}

function parseStoredState<T>(stored: string): { value: T; history?: T[] } {
  const data: unknown = JSON.parse(stored);
  if (!isStoredHistory<T>(data)) {
    return { value: data as T };
  }
  return data.history.length > 0 ? data : { value: data.value };
}

/**
 * @fileoverview Builder class for creating enhanced Angular signals
 * Provides a fluent API for configuring signals with features like:
 * - Validation and transformation
 * - History tracking and persistence
 * - Error handling and cleanup
 *
 * @example
 * ```typescript
 * const signal = new SignalBuilder(0)
 *   .validate(x => x >= 0)
 *   .transform(Math.round)
 *   .build();
 * ```
 */

/**
 * Builder class for creating enhanced Angular signals.
 * Uses a fluent API pattern for configuring signal features.
 * @template T The type of value managed by the signal
 */
export class SignalBuilder<T> {
  private readonly options: BuilderOptions<T>;
  private static monitorCounter = 0;
  private static inputCounter = 0;

  /**
   * Creates a new SignalBuilder instance
   * @param initialValue Initial value for the signal
   * @param source Signal this one is enhanced from, kept in sync in both directions
   */
  constructor(initialValue: T, source?: Signal<T>) {
    this.options = {
      initialValue,
      defaultValue: initialValue,
      source,
      validators: [],
      transform: (value: T) => value,
      distinctUntilChanged: false,
      enableHistory: false,
      persistHistory: false,
      autoCleanup: true,
      errorHandlers: [],
    };
  }

  /**
   * Adds a validator function to the signal
   * @param fn Function that validates the signal value
   * @returns Builder instance for chaining
   */
  validate(fn: Validator<T>): SignalBuilder<T> {
    if (!this.options.validators) {
      this.options.validators = [];
    }
    this.options.validators.push(fn);
    return this;
  }

  /**
   * Adds an async validator function to the signal
   * @param fn Async function that validates the signal value with debouncing
   * @returns Builder instance for chaining
   */
  validateAsync(fn: AsyncValidator<T>): SignalBuilder<T> {
    if (!this.options.asyncValidators) {
      this.options.asyncValidators = [];
    }
    this.options.asyncValidators.push(fn);
    return this;
  }

  /**
   * Enables skipping duplicate values
   * @returns Builder instance for chaining
   */
  distinct(): SignalBuilder<T> {
    this.options.distinctUntilChanged = true;
    return this;
  }

  /**
   * Enables history tracking for undo/redo operations
   * @param sizeOrPersist Optional number of states to keep, including the current one, or persist flag (boolean)
   * @returns Builder instance for chaining
   */
  withHistory(sizeOrPersist?: number | boolean): SignalBuilder<T> {
    this.options.enableHistory = true;

    if (typeof sizeOrPersist === 'number') {
      this.options.historySize = sizeOrPersist;
    } else if (typeof sizeOrPersist === 'boolean') {
      this.options.persistHistory = sizeOrPersist;
    }

    return this;
  }

  /**
   * Enables value persistence with optional storage key
   * @param key Storage key. Nothing is stored without one
   * @returns Builder instance for chaining
   */
  persist(key?: string): SignalBuilder<T> {
    this.options.storageKey = key;
    return this;
  }

  /**
   * Adds debounce time to value updates
   * @param ms Debounce time in milliseconds
   * @returns Builder instance for chaining
   */
  debounce(ms: number): SignalBuilder<T> {
    this.options.debounceTime = ms;
    return this;
  }

  /**
   * Adds an error handler for signal operations
   * @param handler Function to handle errors
   * @returns Builder instance for chaining
   */
  onError(handler: ErrorHandler): SignalBuilder<T> {
    if (!this.options.errorHandlers) {
      this.options.errorHandlers = [];
    }
    this.options.errorHandlers.push(handler);
    return this;
  }

  /**
   * Enables debug tracking for this signal instance.
   * @param label Human-readable identifier used by spDebug state exports
   * @returns Builder instance for chaining
   */
  debug(label: string): SignalBuilder<T> {
    this.options.debugLabel = label;
    return this;
  }

  monitor(options: SpMonitorOptions = {}): SignalBuilder<T> {
    this.options.monitorOptions = { ...options };
    return this;
  }

  /**
   * Transforms signal value to a different type
   * @param fn Transform function from T to R
   * @returns New builder instance with type R
   *
   * @remarks
   * This method creates a new builder with the transformed type.
   * Only type-agnostic options are copied (distinctUntilChanged, enableHistory,
   * storageKey, debounceTime, etc.). Type-specific options like validators
   * and transforms are NOT copied since they are incompatible with type R.
   *
   * @example
   * ```typescript
   * const numberSignal = new SignalBuilder(42)
   *   .debounce(300)
   *   .distinct();
   *
   * const stringSignal = numberSignal.map(n => n.toString());
   * // stringSignal is SignalBuilder<string> with debounce and distinct preserved
   * ```
   */
  map<R>(fn: (value: T) => R): SignalBuilder<R> {
    const mappedValue = fn(this.options.initialValue);
    const newBuilder = new SignalBuilder<R>(mappedValue);
    newBuilder.options.distinctUntilChanged = this.options.distinctUntilChanged;
    newBuilder.options.enableHistory = this.options.enableHistory;
    newBuilder.options.historySize = this.options.historySize;
    newBuilder.options.persistHistory = this.options.persistHistory;
    newBuilder.options.storageKey = this.options.storageKey;
    newBuilder.options.debounceTime = this.options.debounceTime;
    newBuilder.options.autoCleanup = this.options.autoCleanup;
    newBuilder.options.errorHandlers = [...(this.options.errorHandlers ?? [])];
    newBuilder.options.monitorOptions = this.options.monitorOptions
      ? { ...this.options.monitorOptions }
      : undefined;

    return newBuilder;
  }

  /**
   * Filters signal updates using a predicate
   * @param predicate Function that returns true to allow updates
   * @returns Builder instance for chaining
   */
  filter(predicate: (value: T) => boolean): SignalBuilder<T> {
    return this.transform((value: T) => {
      if (predicate(value)) {
        return value;
      }
      throw new Error('Filter failed');
    });
  }

  /**
   * Adds a transform function to the signal.
   * Transform functions are applied in the order they are added.
   * @param fn The transform function to add
   */
  transform(fn: Transform<T>): SignalBuilder<T> {
    // Initialize transforms array if needed
    if (!this.options.transforms) {
      this.options.transforms = [];
    }

    // Store the transform function
    this.options.transforms.push(fn);

    // Update the main transform function to apply all transforms in sequence
    this.options.transform = (value: T) => {
      // Apply each transform in sequence
      return this.options.transforms!.reduce(
        (result: T, transform: Transform<T>) => {
          return transform(result);
        },
        value,
      );
    };

    return this;
  }

  /**
   * Creates a signal instance for testing
   * @param options Configuration with initial value
   * @returns SignalPlus instance for testing
   */
  static mock<T>(options: { initialValue: T }): SignalPlus<T> {
    return new SignalBuilder<T>(options.initialValue).build();
  }

  /**
   * Builds and returns the configured signal
   * @returns Enhanced signal instance
   */
  build(): SignalPlus<T> {
    return this.copy().createSignal();
  }

  private copy(): SignalBuilder<T> {
    const { options } = this;
    const transforms = options.transforms && [...options.transforms];
    const copy = new SignalBuilder<T>(options.initialValue, options.source);
    Object.assign(copy.options, options, {
      validators: [...(options.validators ?? [])],
      asyncValidators: Array.isArray(options.asyncValidators)
        ? [...options.asyncValidators]
        : options.asyncValidators,
      errorHandlers: [...(options.errorHandlers ?? [])],
      transforms,
      transform: transforms
        ? (value: T) =>
            transforms.reduce((result, transform) => transform(result), value)
        : options.transform,
    });
    return copy;
  }

  private createSignal(): SignalPlus<T> {
    // Get transform function
    const transform: Transform<T> =
      this.options.transform || ((value: T) => value);

    const conditionalClone = (value: T): T => cloneValue(value);

    const source: Signal<T> | undefined = this.options.source;
    const writableSource = source as WritableSignal<T> | undefined;
    const sourceIsWritable: boolean =
      typeof writableSource?.set === 'function' &&
      typeof writableSource?.update === 'function';

    // A writable source backs the enhanced signal directly, so the two share one
    // cell and stay in sync in both directions without an effect or a copy
    const writable: WritableSignal<T> =
      sourceIsWritable && writableSource
        ? writableSource
        : signal<T>(cloneValue(this.options.initialValue));

    // A read-only source cannot be written, so reads pass through to it
    const isReadOnlySource = !!source && !sourceIsWritable;
    const readValue: () => T = source && isReadOnlySource ? source : writable;

    // Stamped by every write this signal makes, so the source observer can tell
    // its own writes from one made directly on the shared source
    let lastSyncedValue: T = readValue();
    let sourceObserver: EffectRef | null = null;
    const rejectedInputErrors: WritableSignal<string[]> = signal(NO_ERRORS);
    const setCell = (value: T): boolean => {
      const previous = untracked(writable);
      rejectedInputErrors.set(NO_ERRORS);
      writable.set(value);
      lastSyncedValue = untracked(writable);
      return (
        Object.is(lastSyncedValue, value) ||
        !Object.is(lastSyncedValue, previous)
      );
    };
    // Captured here because build() may run in an injection context while the
    // write paths below never do, and they need the same scope this signal
    // belongs to
    const scope: SignalPlusScope = _resolveScope(this.optionalInjector());
    const resetTarget: T = cloneValue(
      source
        ? untracked(readValue)
        : (this.options.defaultValue ?? this.options.initialValue),
    );
    const previousCell: WritableSignal<T> = signal(
      cloneValue(this.options.initialValue),
    );
    const initialCell: WritableSignal<T> = signal(
      cloneValue(this.options.initialValue),
    );
    const rebase = (value: T): void => {
      initialCell.set(conditionalClone(value));
      previousCell.set(conditionalClone(value));
    };
    let restoredFromStorage = false;
    const history: WritableSignal<T[]> = signal([]);
    let debounceTimeout: number | undefined | null = null;
    let redoStack: T[] = [];
    let pendingValue: T | null = null;
    let pendingDueAt = 0;
    let pendingOrder = 0;
    let storedAtInput: string | null = null;
    let isProcessingStorage = false;

    // Single cancellation point for a pending debounced update: clears the
    // timer and resets all debounce state so no site can partially reset it.
    const clearPendingDebounce = (): void => {
      if (debounceTimeout !== null) {
        safeClearTimeout(debounceTimeout);
        debounceTimeout = null;
      }
      pendingValue = null;
      syncStorageListener();
    };

    // Async validation state
    let asyncValidationTimeout: number | undefined | null = null;
    let currentValidationAbortController: AbortController | null = null;
    const isValidatingSignal: WritableSignal<boolean> = signal<boolean>(false);
    const asyncErrorsSignal = signal<string[]>([], { equal: Object.is });
    const clearAsyncErrors = (): void => {
      if (untracked(asyncErrorsSignal).length > 0) {
        asyncErrorsSignal.set([]);
      }
    };

    const enforceHistorySize = (histArray: T[]): T[] =>
      this.limitByHistorySize(histArray, this.options.historySize);

    const enforceRedoStackSize = (redoArray: T[]): T[] =>
      this.limitByHistorySize(redoArray, this.options.historySize);
    const monitorOptions = this.options.monitorOptions;
    const monitorEnabled = Boolean(
      monitorOptions &&
        ((monitorOptions.trackUpdates ?? true) ||
          monitorOptions.trackPerformance),
    );
    const trackPerformance = Boolean(monitorOptions?.trackPerformance);
    const signalName =
      monitorOptions?.label ||
      this.options.debugLabel ||
      this.options.storageKey ||
      `signal-${SignalBuilder.monitorCounter++}`;

    const createMiddlewareContext = (
      oldValue: T,
      newValue: T,
    ): MiddlewareContext<T> => ({
      signalName,
      oldValue,
      newValue,
      timestamp: Date.now(),
    });

    /**
     * Helper function to run async validation with debouncing and cancellation
     * @param value The value to validate
     */
    const runAsyncValidation = async (value: T): Promise<void> => {
      // Cancel any existing async validation
      if (currentValidationAbortController) {
        currentValidationAbortController.abort();
      }

      // Clear any existing timeout
      if (asyncValidationTimeout !== null) {
        safeClearTimeout(asyncValidationTimeout);
        asyncValidationTimeout = null;
      }

      // If no async validators, nothing to do. Snapshot the array so a later
      // mutation of the options object cannot affect the deferred run below.
      const asyncValidators = this.options.asyncValidators;
      if (!asyncValidators || asyncValidators.length === 0) {
        clearAsyncErrors();
        isValidatingSignal.set(false);
        return;
      }

      // Create new abort controller for this validation run
      const controller = new AbortController();
      currentValidationAbortController = controller;

      // Set validating state
      isValidatingSignal.set(true);
      clearAsyncErrors();

      // Use a small debounce for async validation to avoid excessive API calls
      const debounceMs = 50;

      const executeAsyncValidation = async (): Promise<void> => {
        try {
          if (controller.signal.aborted) {
            return;
          }

          const errors: string[] = [];

          for (const validator of asyncValidators) {
            if (controller.signal.aborted) {
              return;
            }

            try {
              const isValid = await validator(value);
              if (!isValid) {
                errors.push('Async validation failed');
              }
            } catch (error) {
              const errorMessage =
                error instanceof Error
                  ? error.message
                  : 'Async validation error';
              errors.push(errorMessage);
            }
          }

          if (!controller.signal.aborted) {
            clearAsyncErrors();
            if (errors.length > 0) {
              asyncErrorsSignal.set(errors);
            }
            isValidatingSignal.set(false);
          }
        } catch (error) {
          if (!controller.signal.aborted) {
            const errorMessage =
              error instanceof Error ? error.message : 'Async validation error';
            asyncErrorsSignal.set([errorMessage]);
            isValidatingSignal.set(false);
          }
        } finally {
          if (currentValidationAbortController === controller) {
            asyncValidationTimeout = null;
          }
        }
      };

      asyncValidationTimeout = safeSetTimeout(
        executeAsyncValidation,
        debounceMs,
      );

      // If safeSetTimeout returned undefined (not in browser), run synchronously for testing
      if (asyncValidationTimeout === undefined) {
        executeAsyncValidation();
      }
    };

    const serializeWithCircularCheck = (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      data: any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      fallbackData?: any,
    ): string => this.serializeWithCircularCheck(data, fallbackData);

    // Initialize history with initial value
    if (this.options.enableHistory) {
      history.set([conditionalClone(untracked(initialCell))]);
    }

    // Load initial value from storage if available
    if (this.options.storageKey && isBrowser()) {
      const stored = safeLocalStorageGet(this.options.storageKey);
      if (stored && stored !== 'undefined') {
        try {
          const { value: storedValue, history: storedHistory } =
            parseStoredState<T>(stored);
          const parsedValue = isReadOnlySource ? readValue() : storedValue;
          const parsedHistory =
            isReadOnlySource &&
            storedHistory &&
            JSON.stringify(storedHistory[storedHistory.length - 1]) !==
              JSON.stringify(parsedValue)
              ? [...storedHistory, parsedValue]
              : storedHistory;

          setCell(parsedValue);
          rebase(parsedValue);
          restoredFromStorage = true;

          if (this.options.enableHistory && parsedHistory) {
            history.set(
              enforceHistorySize(parsedHistory.map((v) => conditionalClone(v))),
            );
          } else if (this.options.enableHistory) {
            history.set([conditionalClone(parsedValue)]);
          }
        } catch (error) {
          this.handleError(error as Error);
        }
      }
    }

    // Add storage event listener
    const handleStorageEvent = (event: StorageEvent) => {
      if (
        !isProcessingStorage &&
        event.key === this.options.storageKey &&
        event.newValue !== null
      ) {
        try {
          if (event.storageArea && event.storageArea !== window.localStorage) {
            return;
          }
          const hasPendingInput = debounceTimeout !== null;
          if (
            hasPendingInput &&
            event.newValue !== safeLocalStorageGet(event.key)
          ) {
            return;
          }

          const { value: parsedValue, history: parsedHistory } =
            parseStoredState<T>(event.newValue);

          if (hasPendingInput && event.newValue !== storedAtInput) {
            clearPendingDebounce();
          }

          const currentValue = conditionalClone(readValue());
          if (!setCell(parsedValue)) {
            return;
          }
          previousCell.set(currentValue);
          redoStack = [];

          if (this.options.enableHistory && parsedHistory) {
            history.set(
              enforceHistorySize(parsedHistory.map((v) => conditionalClone(v))),
            );
          } else if (
            this.options.enableHistory &&
            !isEqual(currentValue, parsedValue)
          ) {
            history.set(
              enforceHistorySize([...history(), conditionalClone(parsedValue)]),
            );
          }

          notifySubscribers(parsedValue);
        } catch (error) {
          this.handleError(error as Error);
        }
      }
    };

    // Store cleanup callback for storage listener
    let storageListenerCleanup: (() => void) | undefined;
    let releaseOwner: (() => void) | undefined;

    let isOwnerDestroyed = false;
    let isStorageWatched = true;
    let isTrackingReleased = false;

    const addStorageListener = (): void => {
      if (
        storageListenerCleanup ||
        isReadOnlySource ||
        !this.options.storageKey ||
        !isBrowser()
      ) {
        return;
      }
      storageListenerCleanup = safeAddEventListener(
        'storage',
        handleStorageEvent,
      );
    };

    const removeStorageListener = (): void => {
      storageListenerCleanup?.();
      storageListenerCleanup = undefined;
    };

    const syncStorageListener = (): void => {
      if (isStorageWatched || debounceTimeout !== null) {
        addStorageListener();
      } else {
        removeStorageListener();
      }
    };

    const releaseTracking = (): void => {
      if (isTrackingReleased) {
        return;
      }
      isTrackingReleased = true;
      if (this.options.debugLabel) {
        _releaseDebugSignal(scope, this.options.debugLabel);
      }
      if (monitorEnabled) {
        _releaseMonitoredSignal(signalName);
      }
    };

    addStorageListener();
    if (
      this.options.autoCleanup !== false &&
      (storageListenerCleanup || this.options.debugLabel || monitorEnabled)
    ) {
      releaseOwner = this.optionalDestroyRef()?.onDestroy(() => {
        isOwnerDestroyed = true;
        isStorageWatched = false;
        releaseOwner = undefined;
        syncStorageListener();
        releaseTracking();
      });
    }

    let nextSubId = 0;
    const subscribers = new Map<number, (value: T) => void>();
    let isCleanedUp = false;

    let deliveryCount = 0;
    const deliverNotification: (value: T) => void = (value: T) => {
      if (isCleanedUp) return;
      const delivery = ++deliveryCount;

      if (this.options.debugLabel) {
        _recordDebugUpdate(scope, this.options.debugLabel, value);
      }

      Array.from(subscribers).forEach(([id, callback]) => {
        if (delivery !== deliveryCount || !subscribers.has(id)) {
          return;
        }
        try {
          callback(value);
        } catch (error) {
          this.handleError(error as Error);
        }
      });

      if (delivery !== deliveryCount || isCleanedUp) {
        return;
      }

      // Trigger async validation after subscribers are notified
      runAsyncValidation(value).catch((error) => {
        this.handleError(error as Error);
      });
    };

    const notifySubscribers: (value: T) => void = (value: T) => {
      if (isCleanedUp) return;

      if (_deferBatchNotification(signalInstance, value, deliverNotification)) {
        return;
      }

      deliverNotification(value);
    };

    const getValidationErrors = (value: T): string[] =>
      this.collectValidationErrors(
        this.options.validators as Validator<T>[],
        value,
      );

    const getCurrentErrors = (): string[] => [
      ...getValidationErrors(readValue()),
      ...rejectedInputErrors(),
    ];

    const subscribe: (callback: (value: T) => void) => () => void = (
      callback: (value: T) => void,
    ): (() => void) => {
      const subId: number = nextSubId++;
      subscribers.set(subId, callback);
      if (!isCleanedUp) {
        isStorageWatched = !isOwnerDestroyed;
        syncStorageListener();
      }

      // Always notify with current value immediately
      try {
        callback(readValue());
      } catch (error) {
        this.handleError(error as Error);
      }

      // Return cleanup function
      return () => {
        subscribers.delete(subId);
        if (subscribers.size === 0) {
          // Cleanup storage event listener
          isStorageWatched = false;
          syncStorageListener();
        }
      };
    };

    const writeStorage = (): void => {
      try {
        isProcessingStorage = true;
        const value = untracked(() => readValue());
        const shouldStoreHistory = Boolean(
          this.options.enableHistory && this.options.persistHistory,
        );
        let dataToStore: T | StoredHistory<T> = value;
        if (shouldStoreHistory && value !== undefined) {
          dataToStore = { value, history: untracked(() => history()) };
        } else if (isStoredHistory(value)) {
          dataToStore = { value, history: [value] };
        }

        const serialized = serializeWithCircularCheck(dataToStore, value);
        safeLocalStorageSet(this.options.storageKey!, serialized);
      } catch (error) {
        this.handleError(error as Error);
      } finally {
        isProcessingStorage = false;
      }
    };

    const persistState = (): void => {
      if (!this.options.storageKey || !isBrowser()) {
        return;
      }
      if (!_deferTransactionPersistence(signalInstance, writeStorage)) {
        writeStorage();
      }
    };

    const updateValue: (
      val: T,
      skipValidation?: boolean,
      skipTransform?: boolean,
      onRejected?: (error: Error) => void,
      replaced?: { value: T },
    ) => void = (
      val: T,
      skipValidation = false,
      skipTransform = false,
      onRejected?: (error: Error) => void,
      replaced?: { value: T },
    ) => {
      const currentValue: T = replaced ? replaced.value : readValue();
      try {
        // Apply transform first
        const transformedValue: T = skipTransform ? val : transform(val);

        // Then validate the transformed value
        if (!skipValidation) {
          const validationErrors = getValidationErrors(transformedValue);
          if (validationErrors.length > 0) {
            throw new Error(validationErrors[0]);
          }
        }

        // Check if value is distinct
        if (
          this.options.distinctUntilChanged &&
          isEqual(currentValue, transformedValue)
        ) {
          if (!replaced && debounceTimeout !== null) {
            _trackTransactionWrite(signalInstance, val);
            clearPendingDebounce();
          }
          rejectedInputErrors.set(NO_ERRORS);
          return;
        }

        const oldValue = conditionalClone(currentValue);
        spRunMiddleware(
          createMiddlewareContext(oldValue, conditionalClone(transformedValue)),
          scope,
        );

        const monitorStart =
          monitorEnabled && trackPerformance ? performance.now() : 0;

        _trackTransactionWrite(signalInstance, val);
        if (!replaced) {
          clearPendingDebounce();
        }
        if (!setCell(transformedValue)) {
          return;
        }
        previousCell.set(oldValue);

        if (this.options.enableHistory) {
          redoStack = [];
          history.set(
            enforceHistorySize([
              ...history(),
              conditionalClone(transformedValue),
            ]),
          );
        }

        persistState();

        if (monitorEnabled) {
          const duration = trackPerformance
            ? performance.now() - monitorStart
            : 0;
          spMonitor.recordUpdate(signalName, duration);
        }

        if (!isCleanedUp) {
          notifySubscribers(transformedValue);
        }
      } catch (error) {
        onRejected?.(error as Error);
        this.handleError(error as Error);
        throw error;
      }
    };

    // Set initial value without applying transforms. A source-backed signal is
    // seeded from the live source instead, so a change made between enhance()
    // and build() is not overwritten by the value captured at enhance() time.
    if (source && !restoredFromStorage) {
      rebase(untracked(readValue));
      if (this.options.enableHistory) {
        history.set([conditionalClone(untracked(readValue))]);
      }
    } else if (!restoredFromStorage) {
      setCell(conditionalClone(untracked(initialCell)));
    }

    if (this.options.debugLabel) {
      _trackDebugSignal(scope, this.options.debugLabel, readValue());
    }
    if (monitorEnabled) {
      _trackMonitoredSignal(signalName, monitorOptions?.slowThresholdMs);
    }

    // A write that cannot reach the source would silently desynchronise the two
    const assertSourceWritable: () => void = () => {
      if (source && !sourceIsWritable) {
        throw spCreateError(SpErrorCode.SRC_001, {
          signalName,
          currentValue: readValue(),
        });
      }
    };

    const readLatestInput = (): T =>
      debounceTimeout === null ? readValue() : (pendingValue as T);

    const stagePendingValue = (): (() => void) =>
      untracked(() => {
        const committedValue = writable();
        const stagedValue = transform(pendingValue as T);
        const [message] = getValidationErrors(stagedValue);
        if (message !== undefined) {
          throw new Error(message);
        }
        writable.set(stagedValue);
        return () => writable.set(committedValue);
      });

    const commitPendingValue = (): void => {
      const unsettledErrors: string[] = [UNSETTLED_INPUT_ERROR];
      // Every cancellation path clears this timer synchronously, so a
      // firing callback always has a legitimate pending value (which
      // may itself be null for nullable T).
      const finalValue = pendingValue as T;
      _trackTransactionWrite(signalInstance, finalValue);
      pendingValue = null;
      debounceTimeout = null;
      syncStorageListener();

      rejectedInputErrors.set(unsettledErrors);
      updateValue(finalValue, false, false, (error) => {
        if (untracked(rejectedInputErrors) === unsettledErrors) {
          rejectedInputErrors.set([error.message]);
        }
      });
    };

    const commitWhenDue = (): void => {
      try {
        commitPendingValue();
      } catch (error) {
        if (!this.options.errorHandlers?.length) {
          throw error;
        }
      }
    };

    const schedulePendingValue = (value: T): void => {
      pendingValue = value;
      pendingDueAt = Date.now() + this.options.debounceTime!;
      pendingOrder = SignalBuilder.inputCounter++;
      storedAtInput = this.options.storageKey
        ? safeLocalStorageGet(this.options.storageKey)
        : null;
      debounceTimeout = safeSetTimeout(
        commitWhenDue,
        this.options.debounceTime!,
      );
      syncStorageListener();
    };

    const processValue: (value: T) => void = (value: T) => {
      // Prevent setValue after destroy
      if (isCleanedUp) {
        return;
      }

      assertSourceWritable();

      try {
        // Handle debounce
        if (
          this.options.debounceTime &&
          this.options.debounceTime > 0 &&
          isBrowser()
        ) {
          _trackTransactionWrite(signalInstance, value);
          clearPendingDebounce();
          schedulePendingValue(value);
        } else {
          updateValue(value);
        }
      } catch (error) {
        spRunMiddlewareError(
          error as Error,
          createMiddlewareContext(
            conditionalClone(readValue()),
            conditionalClone(value),
          ),
          scope,
        );
        throw error;
      }
    };
    const signalInstance: SignalPlus<T> = {
      _scope: scope,
      get value() {
        return readValue();
      },
      get previousValue() {
        return untracked(previousCell);
      },
      get initialValue() {
        return untracked(initialCell);
      },
      signal: computed(() => readValue()),
      writable: sourceIsWritable
        ? writable
        : guardWritable(writable, processValue, readLatestInput),
      set: processValue,
      setValue: processValue,
      update: (fn: (current: T) => T) => {
        let newValue: T;
        try {
          newValue = fn(readLatestInput());
        } catch (error) {
          spRunMiddlewareError(
            error as Error,
            createMiddlewareContext(
              conditionalClone(readValue()),
              conditionalClone(readValue()),
            ),
            scope,
          );
          this.handleError(error as Error);
          throw error;
        }

        processValue(newValue);
      },
      reset: () => {
        if (isCleanedUp) {
          return;
        }

        try {
          assertSourceWritable();

          const resetValue: T = transform(conditionalClone(resetTarget));
          const currentValue: T = conditionalClone(readValue());

          _trackTransactionWrite(signalInstance, resetValue);

          // Clear any pending debounce timeout to prevent race conditions
          clearPendingDebounce();

          if (!setCell(resetValue)) {
            return;
          }
          previousCell.set(currentValue);
          initialCell.set(conditionalClone(resetValue));
          redoStack = [];
          if (this.options.enableHistory) {
            history.set([conditionalClone(resetValue)]);
          }

          // Handle storage
          persistState();

          // Notify subscribers
          notifySubscribers(resetValue);
        } catch (error) {
          this.handleError(error as Error);
          throw error;
        }
      },
      validate: () => getCurrentErrors().length === 0,
      errors: computed(() => getCurrentErrors()),
      isValid: computed(() => getCurrentErrors().length === 0),
      isValidating: computed(() => isValidatingSignal()),
      asyncErrors: computed(() => asyncErrorsSignal()),
      isDirty: computed(() => !isEqual(readValue(), initialCell())),
      hasChanged: computed(() => !isEqual(readValue(), previousCell())),
      history: computed(() => (this.options.enableHistory ? history() : [])),
      undo: () => {
        if (isCleanedUp || !this.options.enableHistory) return;

        const currentHistory: T[] = history();
        if (currentHistory.length <= 1) {
          if (debounceTimeout !== null) {
            _trackTransactionWrite(signalInstance, readValue());
            clearPendingDebounce();
          }
          return;
        }

        const currentValue: T = conditionalClone(readValue());
        const restoredValue: T = conditionalClone(
          currentHistory[currentHistory.length - 2],
        );

        assertSourceWritable();

        _trackTransactionWrite(signalInstance, restoredValue);

        // Clear any pending debounce timeout to prevent race conditions
        clearPendingDebounce();

        if (!setCell(restoredValue)) return;
        previousCell.set(currentValue);

        // Move current value to redo stack
        redoStack.push(conditionalClone(currentValue));
        // Enforce redo stack size limit
        redoStack = enforceRedoStackSize(redoStack);

        history.set(currentHistory.slice(0, -1));
        persistState();

        // Notify subscribers
        notifySubscribers(restoredValue);
      },
      redo: () => {
        if (
          isCleanedUp ||
          !this.options.enableHistory ||
          redoStack.length === 0
        ) {
          return;
        }

        // Get the value to redo
        const valueToRedo: T = conditionalClone(
          redoStack[redoStack.length - 1],
        );
        const currentValue: T = conditionalClone(readValue());

        assertSourceWritable();

        _trackTransactionWrite(signalInstance, valueToRedo);

        // Clear any pending debounce timeout to prevent race conditions
        clearPendingDebounce();

        if (!setCell(valueToRedo)) return;
        previousCell.set(currentValue);
        redoStack.pop();

        // Add it to history
        history.set([...history(), conditionalClone(valueToRedo)]);
        persistState();

        // Notify subscribers
        notifySubscribers(valueToRedo);
      },
      subscribe,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      pipe: <R>(...operators: any[]): SignalPlus<R> => {
        // Create a computed signal that applies operators to the source signal
        const computedSignal: Signal<R> = computed(() => {
          try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            let value: any = readValue();
            for (const op of operators) {
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              const intermediateSignal: WritableSignal<any> = signal(value);
              value = op(intermediateSignal)();
            }
            return value as R;
          } catch (error) {
            this.handleError(error as Error);
            throw error;
          }
        });

        // Get transformed initial value
        let transformedInitialValue: R;
        try {
          transformedInitialValue = computedSignal();
        } catch (error) {
          this.handleError(error as Error);
          throw error;
        }

        // Create a new builder with the transformed initial value
        const resultBuilder = new SignalBuilder<R>(transformedInitialValue);

        // Build the new signal
        const result: SignalPlus<R> = resultBuilder.build();

        // Subscribe to source changes
        const unsubscribe = signalInstance.subscribe(() => {
          try {
            result.setValue(computedSignal());
          } catch (error) {
            this.handleError(error as Error);
            throw error;
          }
        });
        const destroyResult = result.destroy;
        result.destroy = () => {
          unsubscribe();
          destroyResult();
        };

        return result;
      },
      destroy: () => {
        // Prevent multiple destroy calls
        if (isCleanedUp) {
          return;
        }

        const errors: Error[] = [];
        const cleanupSteps: string[] = [];

        // Helper function to safely execute cleanup steps
        const safeCleanup = (stepName: string, cleanupFn: () => void): void => {
          try {
            cleanupFn();
            cleanupSteps.push(`${stepName}: SUCCESS`);
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : String(error);
            const cleanupError = new Error(
              `Failed to ${stepName.toLowerCase()}: ${errorMessage}`,
            );
            errors.push(cleanupError);
            cleanupSteps.push(`${stepName}: FAILED - ${errorMessage}`);
          }
        };

        // Step 1: Mark as cleaned up (must be first to prevent operations during cleanup)
        safeCleanup('Set cleanup flag', () => {
          isCleanedUp = true;
          isStorageWatched = false;
        });

        // Step 2: Clear all subscribers
        safeCleanup('Clear subscribers', () => {
          subscribers.clear();
        });

        // Step 2.5: Stop observing the shared source
        safeCleanup('Destroy source observer', () => {
          sourceObserver?.destroy();
          sourceObserver = null;
        });

        // Step 3: Cleanup storage event listener
        safeCleanup('Cleanup storage listener', () => {
          releaseOwner?.();
          releaseOwner = undefined;
          removeStorageListener();
        });

        safeCleanup('Release debug and monitor records', releaseTracking);

        // Step 4: Clear any pending debounce timeout
        safeCleanup('Clear debounce timeout', clearPendingDebounce);

        // Step 4.5: Clear async validation timeout and abort controller
        safeCleanup('Clear async validation', () => {
          if (asyncValidationTimeout !== null) {
            safeClearTimeout(asyncValidationTimeout);
            asyncValidationTimeout = null;
          }
          if (currentValidationAbortController) {
            currentValidationAbortController.abort();
            currentValidationAbortController = null;
          }
          isValidatingSignal.set(false);
          clearAsyncErrors();
        });

        // Step 5: Clear pending value
        safeCleanup('Clear pending value', () => {
          pendingValue = null;
        });

        // Step 6: Clear history and redo stack (if enabled)
        safeCleanup('Clear history and redo stack', () => {
          if (this.options.enableHistory) {
            history.set([]);
          }
          redoStack = [];
        });

        // Step 7: Reset processing flags
        safeCleanup('Reset processing flags', () => {
          isProcessingStorage = false;
        });

        // Handle errors: log and notify error handlers
        if (errors.length > 0) {
          const errorDetails = {
            totalErrors: errors.length,
            errors: errors.map((e) => ({
              message: e.message,
              stack: e.stack,
            })),
            cleanupSteps: cleanupSteps,
            signalInfo: {
              hasStorage: !!this.options.storageKey,
              hasHistory: !!this.options.enableHistory,
              hasDebounce: !!this.options.debounceTime,
              subscriberCount: subscribers.size,
            },
          };

          // Log detailed error information
          console.error(
            `Signal cleanup encountered ${errors.length} error(s) during destroy:`,
            errorDetails,
          );

          // Call custom error handlers if available
          if (
            this.options.errorHandlers &&
            this.options.errorHandlers.length > 0
          ) {
            const cleanupError = new Error(
              `Cleanup failed with ${errors.length} error(s): ${errors.map((e) => e.message).join('; ')}`,
            );
            // Attach additional context to error
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (cleanupError as any).cleanupDetails = errorDetails;

            this.options.errorHandlers.forEach((handler, index) => {
              try {
                handler(cleanupError);
              } catch (handlerError) {
                const handlerErrorMessage =
                  handlerError instanceof Error
                    ? handlerError.message
                    : String(handlerError);
                console.error(
                  `Error handler #${index + 1} failed during cleanup: ${handlerErrorMessage}`,
                  handlerError,
                );
              }
            });
          }
        }
      },
      _clearPendingOperations: () => {
        // Clear any pending debounce timeout without destroying the signal
        clearPendingDebounce();
      },
      _flushPendingOperations: () => {
        if (debounceTimeout !== null) {
          safeClearTimeout(debounceTimeout);
          commitPendingValue();
        }
      },
      _getPendingInput: () =>
        debounceTimeout === null
          ? undefined
          : {
              value: pendingValue as T,
              dueAt: pendingDueAt,
              order: pendingOrder,
              stage: stagePendingValue,
              reportRejection: (error) => this.handleError(error),
            },
      _setValueImmediate: (value: T) => {
        // First clear any pending operations
        clearPendingDebounce();

        // Apply transformations
        let transformedValue: T = value;
        if (this.options.transform) {
          transformedValue = this.options.transform(value);
        }

        // Set the value immediately without going through processValue
        // This bypasses debounce, validation, and subscribers
        setCell(transformedValue);

        // Update history manually if enabled
        if (this.options.enableHistory) {
          const currentHistory: readonly T[] = history();
          const newHistory: T[] = [
            ...currentHistory,
            conditionalClone(transformedValue),
          ];
          history.set(enforceHistorySize(newHistory));
          redoStack.length = 0; // Clear redo stack
        }

        // Update persistence if enabled
        persistState();

        // Notify subscribers immediately
        subscribers.forEach((callback) => callback(transformedValue));
      },
      _setHistoryImmediate: (historyArray: T[]) => {
        // Directly set the history without any side effects
        // This is used primarily for transaction rollback
        if (this.options.enableHistory) {
          history.set(enforceHistorySize([...historyArray]));
        }
      },
      _getTransactionSnapshot: () => ({
        value: readValue(),
        history: this.options.enableHistory ? [...history()] : [],
        redo: [...redoStack],
        previousValue: untracked(previousCell),
        initialValue: untracked(initialCell),
        rejectedErrors: rejectedInputErrors(),
        pendingInput:
          debounceTimeout === null
            ? undefined
            : { value: pendingValue as T, storedAtInput },
      }),
      _restoreTransactionSnapshot: (
        snapshot: SignalTransactionSnapshot<T>,
        persist = false,
      ) => {
        clearPendingDebounce();

        const attemptedValue = readValue();
        setCell(snapshot.value);
        previousCell.set(snapshot.previousValue);
        initialCell.set(snapshot.initialValue);
        rejectedInputErrors.set(snapshot.rejectedErrors ?? NO_ERRORS);
        if (this.options.enableHistory) {
          history.set([...snapshot.history]);
        }
        redoStack = [...snapshot.redo];
        if (snapshot.pendingInput && !isCleanedUp) {
          schedulePendingValue(snapshot.pendingInput.value);
          storedAtInput = snapshot.pendingInput.storedAtInput;
        }
        if (persist) {
          persistState();
        }
        if (!Object.is(attemptedValue, snapshot.value)) {
          _runMiddlewareRollback(
            createMiddlewareContext(
              conditionalClone(attemptedValue),
              conditionalClone(snapshot.value),
            ),
            scope,
          );
        }

        notifySubscribers(snapshot.value);
      },
    };

    if (source) {
      lastSyncedValue = readValue();
      const injector: Injector | null = this.optionalInjector();

      // Without an injector there is nothing to own an effect. Reads still see
      // source writes, because the two share a cell; only the bookkeeping below
      // is skipped, which is what the API docs record as the limitation.
      if (injector) {
        sourceObserver = effect(
          () => {
            const next = source();
            untracked(() => {
              if (isCleanedUp || Object.is(next, lastSyncedValue)) {
                return;
              }

              // Written straight to the shared source, so the value is already
              // in the cell. Transform is skipped deliberately: re-transforming
              // would write a different value back and never settle.
              const priorValue = lastSyncedValue;
              lastSyncedValue = next;
              updateValue(next, true, true, undefined, { value: priorValue });
            });
          },
          { injector },
        );
      }
    }

    return signalInstance;
  }

  private optionalInjector(): Injector | null {
    try {
      return inject(Injector, { optional: true });
    } catch {
      return null;
    }
  }

  private optionalDestroyRef(): DestroyRef | null {
    try {
      return inject(DestroyRef, { optional: true });
    } catch {
      return null;
    }
  }

  private limitByHistorySize<V>(values: V[], historySize?: number): V[] {
    return historySize === undefined
      ? values
      : values.slice(-Math.max(historySize, 1));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private serializeWithCircularCheck(data: any, fallbackData?: any): string {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const safeStringify = (obj: any): string => {
      const seen = new WeakSet();
      return JSON.stringify(obj, (key, value) => {
        if (value !== null && typeof value === 'object') {
          if (seen.has(value)) {
            return '[Circular Reference]';
          }
          seen.add(value);
        }
        return value;
      });
    };

    try {
      return JSON.stringify(data);
    } catch (error) {
      if (error instanceof TypeError && error.message.includes('circular')) {
        return safeStringify(data);
      }

      if (fallbackData !== undefined) {
        try {
          return JSON.stringify(fallbackData);
        } catch (fallbackError) {
          if (
            fallbackError instanceof TypeError &&
            fallbackError.message.includes('circular')
          ) {
            return safeStringify(fallbackData);
          }
          throw fallbackError;
        }
      }

      throw error;
    }
  }

  private collectValidationErrors<V>(
    validators: Validator<V>[] | undefined,
    value: V,
  ): string[] {
    try {
      if (!validators || validators.length === 0) {
        return [];
      }

      const errors: string[] = [];
      for (const validator of validators) {
        try {
          const result = validator(value);
          if (result === true) {
            continue;
          }
          if (typeof result === 'string') {
            errors.push(result);
            continue;
          }
          errors.push('Validation failed');
          break;
        } catch (error) {
          this.handleError(error as Error);
          errors.push(
            error instanceof Error ? error.message : 'Validation failed',
          );
          break;
        }
      }

      return errors;
    } catch (error) {
      this.handleError(error as Error);
      return ['Validation failed'];
    }
  }

  /**
   * Internal method to handle errors through registered error handlers.
   * @param error The error to handle
   */
  private handleError(error: Error): void {
    if (this.options.errorHandlers && this.options.errorHandlers.length > 0) {
      const handlerFailures: Error[] = [];

      this.options.errorHandlers.forEach((handler, index) => {
        try {
          handler(error);
        } catch (handlerError) {
          // Collect handler failures for comprehensive reporting
          const handlerFailure = new Error(
            `Error handler #${index + 1} failed: ${handlerError instanceof Error ? handlerError.message : String(handlerError)}`,
          );
          handlerFailure.cause = handlerError;
          handlerFailures.push(handlerFailure);

          // Log individual handler failure with context
          console.error(
            `Error handler #${index + 1} failed while processing error "${error.message}":`,
            handlerError,
          );
        }
      });

      // If any handlers failed, provide comprehensive summary
      if (handlerFailures.length > 0) {
        console.error(
          `⚠️ ${handlerFailures.length} of ${this.options.errorHandlers.length} error handler(s) failed. Original error: "${error.message}"`,
        );

        // In development, re-throw the first handler failure to make it more visible
        if (isDevMode()) {
          throw handlerFailures[0];
        }
      }
    }
  }
}
