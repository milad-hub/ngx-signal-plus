import type { PendingTaskRegistry } from '../core/scope';
import { OptimisticUpdate, Query, QueryCache } from './query-cache';
import { QueryOptions, QueryState } from './query-types';

/**
 * Central manager for queries with caching, refetching, and invalidation.
 *
 * @example
 * ```typescript
 * const queryClient = new QueryClient({
 *   defaultOptions: { staleTime: 5000, retry: 3 }
 * });
 * setGlobalQueryClient(queryClient);
 *
 * // Get/set cache
 * const user = queryClient.getQueryData(['user', id]);
 * queryClient.setQueryData(['user', id], newUser);
 * queryClient.invalidateQueries(['user', id]);
 * ```
 */
export class QueryClient {
  private queryCache: QueryCache;
  private mutationCache = new Map<string, unknown>();
  private disposed = false;
  private defaultOptions: Partial<QueryOptions> = {
    staleTime: 0,
    cacheTime: 5 * 60 * 1000,
    retry: 0,
    retryDelay: 10,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    structuralSharing: true,
  };

  /**
   * Creates a new QueryClient.
   *
   * @param options - Configuration with default query options
   */
  constructor(options: { defaultOptions?: Partial<QueryOptions> } = {}) {
    this.queryCache = new QueryCache();
    if (options.defaultOptions) {
      this.defaultOptions = {
        ...this.defaultOptions,
        ...options.defaultOptions,
      };
    }
    this.queryCache.scheduleGC();
  }

  /**
   * Gets cached data for a query.
   *
   * @template T - Data type
   * @param queryKey - Query identifier
   * @returns Cached data or undefined
   */
  getQueryData<T>(queryKey: string[]): T | undefined {
    const query = this.queryCache.get<T>(queryKey);
    return query?.getState().data;
  }

  /**
   * Sets or updates cached data for a query.
   *
   * @template T - Data type
   * @param queryKey - Query identifier
   * @param updater - New data or updater function
   * @param markStale - Mark as stale after updating (default: false)
   */
  setQueryData<T>(
    queryKey: string[],
    updater: T | ((old: T | undefined) => T),
    markStale = false,
  ): void {
    this.getOrSeedQuery<T>(queryKey).setOptimisticData(updater, markStale);
  }

  _applyOptimisticUpdate<T>(
    queryKey: string[],
    update: (old: T | undefined) => T,
  ): OptimisticUpdate {
    const query = this.getOrSeedQuery<T>(queryKey);
    const { commit, rollback } = query._applyOptimisticUpdate(update);
    const isReplaced = () => this.queryCache.get<T>(queryKey) !== query;
    return {
      commit: () => commit() || isReplaced(),
      rollback: () => rollback() || isReplaced(),
    };
  }

  private getOrSeedQuery<T>(queryKey: string[]): Query<T> {
    let query = this.queryCache.get<T>(queryKey);
    if (!query) {
      query = new Query<T>(queryKey, {
        ...(this.defaultOptions as Partial<QueryOptions<T>>),
        queryKey,
        queryFn: undefined,
        initialData: undefined,
      });
      this.queryCache.set(queryKey, query);
    }
    return query;
  }

  /**
   * Marks queries as stale and triggers refetch.
   *
   * @param queryKey - Query to invalidate (omit for all queries)
   */
  invalidateQueries(queryKey?: string[]): void {
    if (queryKey) {
      this.queryCache.invalidate(queryKey);
    } else {
      this.queryCache.invalidateAll();
    }
  }

  /**
   * Refetches queries immediately.
   *
   * @param queryKey - Query to refetch (omit for all active queries)
   * @returns Promise that resolves when refetch completes
   */
  refetchQueries(queryKey?: string[]): Promise<void> {
    const promises: Promise<unknown>[] = [];
    if (queryKey) {
      const query = this.queryCache.get(queryKey);
      if (query) {
        promises.push(query.fetch());
      }
    } else {
      const queries = this.queryCache.getAll();
      queries.forEach((q) => {
        if (q.hasEnabledObservers()) {
          promises.push(q.fetch());
        }
      });
    }
    return this._whenSettled(Promise.all(promises));
  }

  resetQueries(): void {
    this.queryCache.invalidateAll();
  }

  clear(): void {
    this.queryCache.invalidateAll();
    this.mutationCache.clear();
  }

  getQueryCache(): QueryCache {
    return this.queryCache;
  }

  getDefaultOptions(): Partial<QueryOptions> {
    return this.defaultOptions;
  }

  setDefaultOptions(options: Partial<QueryOptions>): void {
    this.defaultOptions = { ...this.defaultOptions, ...options };
  }

  /**
   * Fetches a query and returns the data.
   *
   * @template T - Data type
   * @param queryKey - Query identifier
   * @param options - Query options with queryFn
   * @returns Promise with the data
   */
  fetchQuery<T>(queryKey: string[], options: QueryOptions<T>): Promise<T> {
    return this.ensureQuery(queryKey, options).fetch();
  }

  private ensureQuery<T>(
    queryKey: string[],
    options: QueryOptions<T>,
  ): Query<T> {
    const mergedOptions: QueryOptions<T> = {
      ...(this.defaultOptions as Partial<QueryOptions<T>>),
      ...options,
    };
    let query = this.queryCache.get<T>(queryKey);

    if (query) {
      query._adoptOptions(mergedOptions);
    } else {
      query = new Query<T>(queryKey, mergedOptions);
      this.queryCache.set(queryKey, query);
    }

    return query;
  }

  /**
   * Prefetches a query and caches it, unless the cached data is still fresh.
   *
   * @template T - Data type
   * @param queryKey - Query identifier
   * @param options - Query options with queryFn
   * @returns Promise that resolves when complete
   */
  prefetchQuery<T>(
    queryKey: string[],
    options: QueryOptions<T>,
  ): Promise<void> {
    const query = this.ensureQuery(queryKey, options);
    return query.getState().isStale
      ? this._whenSettled(query.fetch())
      : Promise.resolve();
  }

  cancelQueries(queryKey?: string[]): void {
    if (queryKey) {
      const query = this.queryCache.get(queryKey);
      if (query) {
        query.cancel();
      }
    } else {
      const queries = this.queryCache.getAll();
      queries.forEach((query) => query.cancel());
    }
  }

  /**
   * Gets the current state of a query.
   *
   * @template T - Data type
   * @param queryKey - Query identifier
   * @returns Query state or undefined
   */
  getQueryState<T>(queryKey: string[]): QueryState<T> | undefined {
    const query = this.queryCache.get<T>(queryKey);
    return query?.getState();
  }

  isFetching(): boolean {
    const queries = this.queryCache.getAll();
    return queries.some((q) => q.getState().isFetching);
  }

  isMutating(): boolean {
    return this.mutationCache.size > 0;
  }

  getStats() {
    return this.queryCache.getStats();
  }

  _whenSettled(work: Promise<unknown>): Promise<void> {
    return work.then(
      () => undefined,
      (error) => {
        if (!this.disposed) {
          throw error;
        }
      },
    );
  }

  _trackPendingTasks(pendingTasks: PendingTaskRegistry | null): void {
    this.queryCache._trackPendingTasks(pendingTasks);
  }

  _dispose(): void {
    this.disposed = true;
    this.queryCache._dispose();
    this.mutationCache.clear();
  }
}
