import {
  computed,
  DestroyRef,
  effect,
  EffectRef,
  inject,
  signal,
  Signal,
  untracked,
} from '@angular/core';
import { QueryResult } from './interfaces';
import { createInitialState, Query, SyncedObserver } from './query-cache';
import { getGlobalQueryClient } from './global-query-client';
import { hashQueryKey, hasSignalInKey, isSameValue } from './query-key';
import { QueryOptions, QueryState } from './query-types';

/**
 * Creates a query with automatic caching, refetching, and retry logic.
 *
 * @template T - The type of data returned by the query
 * @param options - Query configuration options
 * @returns QueryResult with reactive signals (data, isLoading, error, etc.)
 *
 * @example
 * ```typescript
 * const userQuery = spQuery({
 *   queryKey: ['user', userId],
 *   queryFn: async () => fetchUser(userId),
 *   staleTime: 5000
 * });
 *
 * userQuery.data();      // Signal<User | undefined>
 * userQuery.isLoading(); // Signal<boolean>
 * await userQuery.refetch();
 * ```
 */
export function spQuery<T>(options: QueryOptions<T>): QueryResult<T> {
  return observeQuery(options).result;
}

export function observeQuery<T>(
  options: QueryOptions<T>,
  dependencies?: Signal<unknown>[],
): { result: QueryResult<T>; query: Signal<Query<T>> } {
  const queryClient = getGlobalQueryClient();

  let destroyRef: DestroyRef | null = null;
  try {
    destroyRef = inject(DestroyRef, { optional: true });
  } catch {
    // Not in injection context - cleanup will be manual if needed
  }

  const queryKey = Array.isArray(options.queryKey)
    ? options.queryKey
    : options.queryKey.key;
  const hasInputs = dependencies !== undefined || hasSignalInKey(queryKey);
  const readDependencies = (): unknown[] =>
    (dependencies ?? []).map((dependency) => dependency());
  const observerOptions: SyncedObserver<T>['options'] = {
    ...(queryClient.getDefaultOptions() as Partial<QueryOptions<T>>),
    ...options,
  };
  const {
    enabled: enabledOption,
    initialData,
    placeholderData,
  } = observerOptions;
  const getPlaceholder = (): T | undefined =>
    typeof placeholderData === 'function'
      ? (placeholderData as () => T)()
      : placeholderData;
  const isEnabled = (): boolean =>
    typeof enabledOption === 'function'
      ? enabledOption()
      : enabledOption !== false;
  observerOptions.enabled = false;
  const isWaiting = (): boolean =>
    dependencies !== undefined && !observerOptions.enabled;
  const getInputs = (): unknown[] => [
    hashQueryKey(queryKey),
    readDependencies(),
  ];
  let seededInputs: unknown[] | undefined;
  const limitInitialData = (): void => {
    const inputs = getInputs();
    if (!isWaiting()) {
      seededInputs ??= inputs;
    }
    observerOptions.initialData =
      !isWaiting() && isSameValue(seededInputs, inputs)
        ? initialData
        : undefined;
  };
  if (hasInputs) {
    observerOptions._getInputs = getInputs;
  }

  const dataSignal = signal<T | undefined>(observerOptions.initialData);
  const errorSignal = signal<Error | null>(null);
  const isLoadingSignal = signal(false);
  const isFetchingSignal = signal(false);
  const isStaleSignal = signal(true);
  const isSuccessSignal = signal(false);
  const isErrorSignal = signal(false);
  const isIdleSignal = signal(true);

  let latestState = createInitialState(observerOptions);
  const publish = (): void => {
    const state = isWaiting() ? createInitialState<T>({}) : latestState;
    untracked(() => {
      dataSignal.set(
        state.data === undefined && state.isLoading
          ? getPlaceholder()
          : state.data,
      );
      errorSignal.set(state.error);
      isLoadingSignal.set(state.isLoading);
      isFetchingSignal.set(state.isFetching);
      isStaleSignal.set(state.isStale || observerOptions.staleTime === 0);
      isSuccessSignal.set(state.isSuccess);
      isErrorSignal.set(state.isError);
      isIdleSignal.set(state.isIdle);
    });
  };

  let destroyed = false;
  const observer: SyncedObserver<T> = {
    options: observerOptions,
    onStateUpdate: (state: QueryState<T>) => {
      latestState = state;
      publish();
    },
    sync: () => {
      if (hasInputs && !destroyed) {
        untracked(sync);
      }
    },
  };

  const querySignal = signal<Query<T> | undefined>(undefined);
  let unsubscribe: (() => void) | undefined;

  const findOrCreateQuery = (): Query<T> => {
    const cache = queryClient.getQueryCache();
    const cached = cache.get<T>(queryKey);
    if (cached) {
      cached._adoptOptions(observerOptions);
      return cached;
    }
    const created = new Query<T>(queryKey, observerOptions);
    cache.set(queryKey, created);
    return created;
  };

  const sync = (): void => {
    const wasEnabled = observerOptions.enabled;
    const enabled = isEnabled();
    observerOptions.enabled = enabled;
    if (hasInputs) {
      limitInitialData();
    }

    const next = findOrCreateQuery();
    const isDataDiscarded =
      enabled &&
      dependencies !== undefined &&
      next._matchDependencies(readDependencies(), observerOptions);

    if (next !== querySignal()) {
      const unsubscribePrevious = unsubscribe;
      querySignal.set(next);
      unsubscribe = next.subscribe(observer);
      unsubscribePrevious?.();
      return;
    }
    if (enabled !== wasEnabled) {
      publish();
    }
    if (enabled && (!wasEnabled || isDataDiscarded)) {
      next._refreshFor(observer);
    }
  };

  untracked(sync);

  let syncEffect: EffectRef | null = null;

  if (destroyRef && (typeof enabledOption === 'function' || hasInputs)) {
    syncEffect = effect(() => {
      isEnabled();
      hashQueryKey(queryKey);
      readDependencies();
      untracked(sync);
    });
  }

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    syncEffect?.destroy();
    syncEffect = null;
    unsubscribe?.();
    unsubscribe = undefined;
  };

  if (destroyRef) {
    destroyRef.onDestroy(destroy);
  }

  const result: QueryResult<T> = {
    data: computed(() => dataSignal()),
    error: computed(() => errorSignal()),
    isLoading: computed(() => isLoadingSignal()),
    isFetching: computed(() => isFetchingSignal()),
    isStale: computed(() => isStaleSignal()),
    isSuccess: computed(() => isSuccessSignal()),
    isError: computed(() => isErrorSignal()),
    isIdle: computed(() => isIdleSignal()),
    refetch: () => {
      if (!destroyed) {
        untracked(sync);
      }
      return untracked(querySignal)!.refetch();
    },
    invalidate: () => {
      untracked(() => {
        isStaleSignal.set(true);
      });
    },
    destroy,
  };

  return { result, query: querySignal as Signal<Query<T>> };
}

/**
 * Helper to create a query with simpler syntax.
 *
 * @template T - The type of data returned
 * @param queryKey - Unique identifier for the query
 * @param queryFn - Function that fetches the data
 * @param options - Additional configuration (optional)
 * @returns QueryResult with reactive signals
 *
 * @example
 * ```typescript
 * const userQuery = createQuery(
 *   ['user', userId],
 *   () => fetchUser(userId),
 *   { staleTime: 5000 }
 * );
 * ```
 */
export function createQuery<T>(
  queryKey: string[],
  queryFn: () => Promise<T>,
  options?: Omit<QueryOptions<T>, 'queryKey' | 'queryFn'>,
): QueryResult<T> {
  return spQuery({
    queryKey,
    queryFn,
    ...options,
  });
}

export function createDependentQuery<T>(
  queryKey: QueryOptions<T>['queryKey'],
  queryFn: () => Promise<T>,
  dependencies: Signal<unknown>[],
  options?: Omit<QueryOptions<T>, 'queryKey' | 'queryFn' | 'enabled'>,
): QueryResult<T> {
  const enabled = computed(() =>
    dependencies.every((dependency) => {
      const value = dependency();
      return value !== undefined && value !== null && value !== false;
    }),
  );

  return observeQuery(
    {
      queryKey,
      queryFn,
      ...options,
      enabled,
    },
    dependencies,
  ).result;
}
