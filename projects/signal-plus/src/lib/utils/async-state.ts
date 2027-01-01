import { computed, signal } from '@angular/core';
import { AsyncStateOptions, SignalAsync } from '../models/async-state.model';
import { isBrowser } from './platform';
import { runCallback } from './run-callback';
import { toError } from './values';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function spAsync<T>(options: AsyncStateOptions<T>): SignalAsync<T> {
  const dataSignal = signal<T | null>(options.initialValue);
  const loadingSignal = signal<boolean>(false);
  const errorSignal = signal<Error | null>(null);

  let cache: { data: T } | null = null;
  let cacheExpiry: number | null = null;
  let isStale = false;
  let currentFetch: Promise<T> | null = null;
  let generation = 0;
  let isFetchOutdated = false;
  let autoFetchTimer: ReturnType<typeof setTimeout> | null = null;

  const isSuccess = computed(() => errorSignal() === null);
  const isError = computed(() => errorSignal() !== null);

  async function request(fetchGeneration: number): Promise<T> {
    const retryCount = options.retryCount ?? 0;

    for (let retries = 0; ; retries++) {
      try {
        return await options.fetcher();
      } catch (err) {
        const error = toError(err);
        if (fetchGeneration !== generation || retries >= retryCount) {
          throw error;
        }

        await delay(options.retryDelay ?? 1000);
        if (fetchGeneration !== generation) {
          throw error;
        }
      }
    }
  }

  async function executeFetch(fetchGeneration: number): Promise<T> {
    if (
      !isStale &&
      cache !== null &&
      cacheExpiry !== null &&
      Date.now() < cacheExpiry
    ) {
      dataSignal.set(cache.data);
      errorSignal.set(null);
      return cache.data;
    }

    loadingSignal.set(true);
    errorSignal.set(null);

    let result: T;
    try {
      result = await request(fetchGeneration);
    } catch (reason) {
      const error = reason as Error;
      if (fetchGeneration === generation) {
        errorSignal.set(error);
        loadingSignal.set(false);
        runCallback('onError', () => options.onError?.(error));
      }
      throw error;
    }

    if (fetchGeneration === generation) {
      if (options.cacheTime && options.cacheTime > 0 && !isFetchOutdated) {
        cache = { data: result };
        cacheExpiry = Date.now() + options.cacheTime;
        isStale = false;
      }

      dataSignal.set(result);
      loadingSignal.set(false);
      runCallback('onSuccess', () => options.onSuccess?.(result));
    }
    return result;
  }

  async function refetch(): Promise<T> {
    if (currentFetch && !isFetchOutdated) {
      return currentFetch;
    }

    generation += 1;
    isFetchOutdated = false;
    const fetch = executeFetch(generation);
    currentFetch = fetch;
    try {
      return await fetch;
    } finally {
      if (currentFetch === fetch) {
        currentFetch = null;
      }
    }
  }

  function invalidate(): void {
    isStale = true;
    cacheExpiry = null;
    isFetchOutdated = currentFetch !== null;
  }

  function dropFetch(): void {
    generation += 1;
    currentFetch = null;
    isFetchOutdated = false;
    loadingSignal.set(false);
  }

  function reset(): void {
    dropFetch();
    if (autoFetchTimer !== null) {
      clearTimeout(autoFetchTimer);
      autoFetchTimer = null;
    }
    dataSignal.set(options.initialValue);
    errorSignal.set(null);
    cache = null;
    cacheExpiry = null;
    isStale = false;
  }

  function mutate(newData: T): void {
    dropFetch();
    dataSignal.set(newData);
    errorSignal.set(null);
    if (cache !== null) {
      cache = { data: newData };
    }
  }

  if (options.autoFetch && isBrowser()) {
    autoFetchTimer = setTimeout(() => {
      autoFetchTimer = null;
      refetch().catch(() => undefined);
    }, 0);
  }

  return {
    data: computed(() => dataSignal()),
    loading: computed(() => loadingSignal()),
    error: computed(() => errorSignal()),
    isSuccess,
    isError,
    refetch,
    invalidate,
    reset,
    mutate,
  };
}
