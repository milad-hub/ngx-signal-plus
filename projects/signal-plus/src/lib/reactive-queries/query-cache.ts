import { untracked } from '@angular/core';
import type { PendingTaskRegistry } from '../core/scope';
import { isBrowser } from '../utils/platform';
import { runCallback } from '../utils/run-callback';
import { shareStructure, toError } from '../utils/values';
import { hashQueryKey, isSameValue } from './query-key';
import {
  QueryKey,
  QueryObserver,
  QueryOptions,
  QueryState,
} from './query-types';

const MAX_TIMER_DELAY = 2 ** 31 - 1;

type QueryConfig<T> = Omit<QueryOptions<T>, 'queryFn'> &
  Partial<Pick<QueryOptions<T>, 'queryFn'>> & {
    _getInputs?: () => unknown[];
  };

interface FetchSource<T> {
  options: QueryConfig<T>;
  inputs?: unknown[];
}

export interface SyncedObserver<T> extends QueryObserver<T> {
  options: QueryOptions<T> & Pick<QueryConfig<T>, '_getInputs'>;
  sync?: () => void;
}

interface ActiveFetch<T> {
  promise: Promise<T>;
  source: FetchSource<T>;
  abortController: AbortController;
  isOutdated: boolean;
  isSettling: boolean;
  isPartial: boolean;
  releaseTask?: () => void;
  followUp?: Promise<T>;
}

interface DataLayer<T> {
  update: (old: T | undefined) => T;
  isSettled: boolean;
}

export interface OptimisticUpdate {
  commit: () => boolean;
  rollback: () => boolean;
}

interface ZoneLike {
  parent: ZoneLike | null;
  getZoneWith(key: string): ZoneLike | null;
  run<R>(callback: () => R): R;
}

interface Zones {
  current: ZoneLike;
  root: ZoneLike;
}

const getZones = (): Zones | undefined => (globalThis as { Zone?: Zones }).Zone;

const getAngularZone = (): ZoneLike | null =>
  getZones()?.current.getZoneWith('isAngularZone') ?? null;

function runOutsideAngular<R>(callback: () => R): R {
  const zone = isBrowser() ? getAngularZone()?.parent : getZones()?.root;
  return zone ? zone.run(callback) : callback();
}

function scheduleTimer(
  callback: () => void,
  delay: number,
): ReturnType<typeof setTimeout> {
  const zone = isBrowser() ? getAngularZone() : null;
  const timer = runOutsideAngular(() =>
    setTimeout(() => (zone ? zone.run(callback) : callback()), delay),
  );
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

export function createInitialState<T>(
  options: Pick<QueryConfig<T>, 'initialData'>,
): QueryState<T> {
  const seeded = options.initialData !== undefined;

  return {
    data: options.initialData,
    error: null,
    isLoading: false,
    isFetching: false,
    isStale: true,
    isSuccess: seeded,
    isError: false,
    isIdle: !seeded,
    dataUpdatedAt: 0,
    errorUpdatedAt: 0,
    fetchCount: 0,
    failureCount: 0,
  };
}

export class QueryCache {
  private queries = new Map<string, Query<unknown>>();
  private gcTimeout: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private pendingTasks: PendingTaskRegistry | null = null;
  private readonly openTasks = new Set<() => void>();

  _trackPendingTasks(pendingTasks: PendingTaskRegistry | null): void {
    this.pendingTasks = pendingTasks;
  }

  _addPendingTask(): (() => void) | undefined {
    if (isBrowser() || this.disposed || !this.pendingTasks) {
      return undefined;
    }

    const removeTask = this.pendingTasks.add();
    const releaseTask = (): void => {
      if (this.openTasks.delete(releaseTask)) {
        removeTask();
      }
    };
    this.openTasks.add(releaseTask);
    return releaseTask;
  }

  get<T>(queryKey: QueryKey | string[]): Query<T> | undefined {
    const key = hashQueryKey(queryKey);
    return this.queries.get(key) as Query<T> | undefined;
  }

  getAll<T>(): Query<T>[] {
    return Array.from(this.queries.values()) as Query<T>[];
  }

  set<T>(queryKey: QueryKey | string[], query: Query<T>): void {
    if (this.disposed) {
      query._dispose();
      return;
    }
    const key = hashQueryKey(queryKey);
    const storedQuery = query as Query<unknown>;
    this.queries.set(key, storedQuery);
    query.setEvictionHandler(() => this.evict(key, storedQuery));
    query._setTaskSource(() => this._addPendingTask());
  }

  delete(queryKey: QueryKey | string[]): void {
    const key = hashQueryKey(queryKey);
    this.evict(key);
  }

  invalidate(queryKey: QueryKey | string[]): void {
    const key = hashQueryKey(queryKey);
    const query = this.queries.get(key);
    if (query) {
      query.invalidate();
    }
  }

  invalidateAll(): void {
    this.queries.forEach((query) => query.invalidate());
  }

  gc(): void {
    const now = Date.now();
    for (const [key, query] of this.queries.entries()) {
      if (query.canBeGarbageCollected(now)) {
        this.evict(key, query);
      }
    }
  }

  scheduleGC(): void {
    if (this.disposed || !isBrowser()) {
      return;
    }
    if (this.gcTimeout) {
      clearTimeout(this.gcTimeout);
    }
    this.gcTimeout = runOutsideAngular(() =>
      setTimeout(() => {
        this.gc();
        this.scheduleGC();
      }, 60000),
    );
  }

  getStats(): {
    totalQueries: number;
    activeQueries: number;
    gcReadyQueries: number;
  } {
    const totalQueries = this.queries.size;
    const activeQueries = Array.from(this.queries.values()).filter((q) =>
      q.hasObservers(),
    ).length;
    const gcReadyQueries = Array.from(this.queries.values()).filter((q) =>
      q.canBeGarbageCollected(Date.now()),
    ).length;

    return { totalQueries, activeQueries, gcReadyQueries };
  }

  _dispose(): void {
    this.disposed = true;
    if (this.gcTimeout) {
      clearTimeout(this.gcTimeout);
      this.gcTimeout = null;
    }
    this.queries.forEach((query) => query._dispose());
    this.queries.clear();
    this.openTasks.forEach((releaseTask) => releaseTask());
  }

  private evict(key: string, expected?: Query<unknown>): void {
    const query = this.queries.get(key);
    if (!query || (expected && query !== expected)) {
      return;
    }

    this.queries.delete(key);
    query.destroy();
  }
}

export class Query<T = unknown> {
  private observers = new Set<SyncedObserver<T>>();
  private source!: FetchSource<T>;
  private state: QueryState<T>;
  private activeFetch: ActiveFetch<T> | null = null;
  private layers: DataLayer<T>[] = [];
  private stateBeforeLayers: QueryState<T> | null = null;
  private hasMissedFetch = false;
  private dependencies: unknown[] | null = null;
  private gcTimeout: ReturnType<typeof setTimeout> | null = null;
  private refetchInterval: ReturnType<typeof setInterval> | null = null;
  private staleTimeout: ReturnType<typeof setTimeout> | null = null;
  private evictionHandler: (() => void) | null = null;
  private addPendingTask: (() => (() => void) | undefined) | null = null;
  private readonly callers = new Set<() => void>();
  private isEvictionDue = false;
  private lastUsedAt = Date.now();
  private disposed = false;

  constructor(
    private queryKey: QueryKey | string[],
    options: QueryConfig<T>,
  ) {
    this.setSource(options);
    this.state = createInitialState(options);
  }

  private get options(): QueryConfig<T> {
    return this.source.options;
  }

  private setSource(options: QueryConfig<T>): void {
    const { _getInputs } = options;
    this.source = { options, inputs: _getInputs && untracked(_getInputs) };
  }

  private isCurrent({ options, inputs }: FetchSource<T>): boolean {
    return (
      !inputs ||
      !options._getInputs ||
      isSameValue(inputs, untracked(options._getInputs))
    );
  }

  /**
   * Enforces the state machine's exclusivity rules on a candidate state
   *
   * @param state The candidate state, before invariants are applied
   * @returns The same state with the mutually exclusive flags reconciled
   *
   * @remarks
   * The status flags describe one of four positions — idle, loading, success,
   * error — so at most one of them may be true. `isFetching` and `isStale` are
   * deliberately outside that set: a background refetch of data already present
   * is both fetching and successful, and staleness is orthogonal to all four.
   *
   * `isIdle` is derived rather than assigned. Idle means there is no data, no
   * error and nothing in flight, which is also where a cancelled first load
   * ends. Data that outlives a cleared error counts as success, so exactly one
   * flag is always true.
   */
  private static withInvariants<S>(state: QueryState<S>): QueryState<S> {
    const isError = state.isError;
    const isSuccess = !isError && (state.isSuccess || state.data !== undefined);
    const isLoading = !isError && !isSuccess && state.isFetching;
    const isIdle = !isSuccess && !isError && !isLoading;

    if (
      isSuccess === state.isSuccess &&
      isLoading === state.isLoading &&
      isIdle === state.isIdle
    ) {
      return state;
    }

    return { ...state, isSuccess, isLoading, isIdle };
  }

  private static sameState<S>(a: QueryState<S>, b: QueryState<S>): boolean {
    return (
      a.data === b.data &&
      a.error === b.error &&
      a.isLoading === b.isLoading &&
      a.isFetching === b.isFetching &&
      a.isStale === b.isStale &&
      a.isSuccess === b.isSuccess &&
      a.isError === b.isError &&
      a.isIdle === b.isIdle &&
      a.dataUpdatedAt === b.dataUpdatedAt &&
      a.errorUpdatedAt === b.errorUpdatedAt &&
      a.fetchCount === b.fetchCount &&
      a.failureCount === b.failureCount
    );
  }

  /**
   * The single write path for query state
   *
   * @param patch The fields this transition changes
   *
   * @remarks
   * Every transition applies the invariants and notifies observers, so no
   * caller can produce a contradictory state or change one silently. A patch
   * that changes nothing notifies nobody.
   */
  private transition(patch: Partial<QueryState<T>>): void {
    const next = Query.withInvariants({ ...this.state, ...patch });

    if (Query.sameState(this.state, next)) {
      return;
    }

    this.state = next;
    this.notify();
  }

  /**
   * Whether the stored data has aged past `staleTime`
   *
   * @returns True when the entry should be treated as stale right now
   */
  private isStaleNow(): boolean {
    if (this.state.isStale) {
      return true;
    }

    const staleTime = this.options.staleTime;

    if (!staleTime && this.state.fetchCount === 0) {
      return true;
    }

    if (staleTime === undefined) {
      return false;
    }

    return Date.now() - this.state.dataUpdatedAt > staleTime;
  }

  subscribe(observer: SyncedObserver<T>): () => void {
    if (this.disposed) {
      observer.onStateUpdate(this.state);
      return () => undefined;
    }
    if (this.gcTimeout) {
      clearTimeout(this.gcTimeout);
      this.gcTimeout = null;
    }

    this.isEvictionDue = false;
    this.observers.add(observer);
    if (this.activeFetch) {
      this.activeFetch.releaseTask ??= this.addPendingTask?.();
    }

    observer.onStateUpdate(this.state);

    this.scheduleRefetch();
    if (!this.refetchInterval) {
      this.scheduleRefetchInterval();
    }
    this._refreshFor(observer);

    return () => {
      this.observers.delete(observer);

      if (this.observers.size === 0) {
        this.lastUsedAt = Date.now();
        this.cancelRefetchInterval();
        this.scheduleGarbageCollection();
        if (this.activeFetch) {
          this.releaseTask(this.activeFetch);
        }
      }
    };
  }

  _refreshFor(observer: QueryObserver<T>): void {
    // Derived rather than the stored flag: with no staleTime, or with one that
    // schedules no timer, the stored flag stays false while the data ages out,
    // and this is the only place that would notice
    if (this.isStaleNow() && observer.options.enabled !== false) {
      this.refetch().catch(() => undefined);
    }
  }

  private notify(): void {
    this.observers.forEach((observer) =>
      runCallback('onStateUpdate', () => observer.onStateUpdate(this.state)),
    );
  }

  fetch(): Promise<T> {
    const releaseTask = this.addPendingTask?.();
    const leave = (): void => {
      if (!this.callers.delete(dismiss)) {
        return;
      }
      releaseTask?.();
      this.lastUsedAt = Date.now();
      if (this.isEvictionDue && this.callers.size === 0) {
        this.scheduleGarbageCollection();
      }
    };
    let result: Promise<T> | null = null;
    let isDismissed = false;
    const dismiss = (): void => {
      isDismissed = true;
      result?.catch(() => undefined);
      leave();
    };
    this.callers.add(dismiss);
    result = this.request(() => (releaseTask ? setTimeout(leave) : leave()));
    if (isDismissed) {
      result.catch(() => undefined);
    }
    return result;
  }

  refetch(): Promise<T> {
    return this.request();
  }

  _fetchWith(queryFn: () => Promise<T>): Promise<T> {
    return this.request(undefined, queryFn);
  }

  private request(
    onSettled?: () => void,
    queryFn?: () => Promise<T>,
  ): Promise<T> {
    const result = new Promise<T>((resolve, reject) => {
      this.startFetch(queryFn).then(
        (data) => {
          onSettled?.();
          resolve(data);
        },
        (error) => {
          onSettled?.();
          if (this.disposed) {
            result.catch(() => undefined);
          }
          reject(error);
        },
      );
    });
    return result;
  }

  private dismissCallers(): void {
    this.callers.forEach((dismiss) => dismiss());
  }

  private async startFetch(queryFn?: () => Promise<T>): Promise<T> {
    if (this.disposed) {
      if (this.state.data !== undefined) {
        return this.state.data;
      }
      throw new Error('Query was destroyed');
    }

    if (this.activeFetch && !this.isCurrent(this.activeFetch.source)) {
      this.dropActiveFetch();
      this.transition({ isFetching: false, isLoading: false, isStale: true });
    }
    if (!this.activeFetch && !this.isCurrent(this.source)) {
      this.replaceSource();
    }

    const active = this.activeFetch;
    if (active) {
      active.isOutdated ||= active.isPartial && !queryFn;
      return active.isOutdated ? this.fetchAfter(active) : active.promise;
    }

    if (!this.options.queryFn) {
      if (this.state.data !== undefined) {
        return this.state.data;
      }
      throw new Error(`Query ${hashQueryKey(this.queryKey)} has no queryFn`);
    }

    const abortController = new AbortController();
    const source = queryFn
      ? { ...this.source, options: { ...this.options, queryFn } }
      : this.source;
    let begin: (request: Promise<T>) => void = () => undefined;
    const fetch: ActiveFetch<T> = {
      promise: new Promise<T>((resolve) => {
        begin = resolve;
      }),
      source,
      abortController,
      isOutdated: false,
      isSettling: false,
      isPartial: queryFn !== undefined,
      releaseTask:
        this.observers.size > 0 ? this.addPendingTask?.() : undefined,
    };
    this.activeFetch = fetch;

    this.transition({
      isLoading: this.state.data === undefined,
      isFetching: true,
      isError: false,
      error: null,
      fetchCount: this.state.fetchCount + 1,
    });
    begin(this.executeFetch(source, abortController.signal));

    try {
      const data = await fetch.promise;
      if (this.activeFetch === fetch && !this.ignoreFetch(fetch)) {
        fetch.isSettling = true;
        this.setData(data, fetch.isOutdated);
      }
      return data;
    } catch (error) {
      if (this.activeFetch === fetch && !this.ignoreFetch(fetch)) {
        fetch.isSettling = true;
        this.setError(toError(error));
      }
      throw error;
    } finally {
      // Only clear state that still belongs to this fetch; a cancel() followed
      // by a refetch() may have replaced it with a newer fetch.
      if (this.activeFetch === fetch) {
        this.activeFetch = null;
        if (fetch.isOutdated && this.hasEnabledObservers()) {
          fetch.followUp = this.refetch();
          fetch.followUp.catch(() => undefined);
        }
      }
      this.releaseTask(fetch);
    }
  }

  private releaseTask(fetch: ActiveFetch<T>): void {
    fetch.releaseTask?.();
    fetch.releaseTask = undefined;
  }

  private async fetchAfter(outdated: ActiveFetch<T>): Promise<T> {
    await outdated.promise.catch(() => undefined);
    if (outdated.abortController.signal.aborted) {
      return outdated.promise;
    }
    outdated.followUp ??= this.refetch();
    return outdated.followUp;
  }

  private ignoreFetch(fetch: ActiveFetch<T>): boolean {
    const isCurrent = this.isCurrent(fetch.source);
    if (isCurrent && this.layers.length === 0) {
      return false;
    }

    this.activeFetch = null;
    this.hasMissedFetch = this.layers.length > 0;
    this.transition({ isFetching: false, isLoading: false, isStale: true });
    if (!isCurrent) {
      this.fetchForObservers();
    }
    return true;
  }

  private syncObservers(): void {
    Array.from(this.observers).forEach((observer) => observer.sync?.());
  }

  private replaceSource(): void {
    this.syncObservers();
    if (this.activeFetch || this.isCurrent(this.source)) {
      return;
    }

    const [heir] = this.observers;
    this.setSource(
      heir
        ? heir.options
        : { ...this.options, queryFn: undefined, _getInputs: undefined },
    );
  }

  private fetchForObservers(): void {
    this.syncObservers();
    if (this.hasEnabledObservers()) {
      this.refetch().catch(() => undefined);
    }
  }

  private dropActiveFetch(): boolean {
    const active = this.activeFetch;
    if (!active) {
      return false;
    }
    this.activeFetch = null;
    active.abortController.abort();
    this.releaseTask(active);
    return !active.isSettling;
  }

  private async executeFetch(
    source: FetchSource<T>,
    signal: AbortSignal,
  ): Promise<T> {
    const { options } = source;
    let attempt = 0;

    for (;;) {
      try {
        if (signal.aborted) {
          throw new Error('Query aborted');
        }

        return await options.queryFn!();
      } catch (error) {
        const { retry = 0, retryDelay = 10 } = options;
        attempt++;

        if (this.disposed || signal.aborted) {
          throw error;
        }

        const shouldRetry =
          typeof retry === 'function'
            ? retry(attempt, toError(error))
            : attempt <= retry;

        if (!shouldRetry) {
          throw error;
        }

        const delay =
          typeof retryDelay === 'function'
            ? retryDelay(attempt)
            : retryDelay * Math.pow(2, attempt - 1);

        await new Promise<void>((resolve) => {
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
          };
          const timer = setTimeout(finish, delay);
          signal.addEventListener('abort', finish);
        });

        if (!this.isCurrent(source)) {
          throw error;
        }
      }
    }
  }

  private setData(received: T, isOutdated: boolean): void {
    const { options } = this;
    const data = options.structuralSharing
      ? shareStructure(this.state.data, received)
      : received;
    this.transition({
      data,
      error: null,
      isLoading: false,
      isFetching: false,
      isSuccess: true,
      isError: false,
      isStale: isOutdated,
      dataUpdatedAt: Date.now(),
      failureCount: 0,
    });
    this.scheduleRefetchInterval();
    this.scheduleStaleUpdate();
    runCallback('onSuccess', () => options.onSuccess?.(data));
    runCallback('onSettled', () => options.onSettled?.(data, null));
  }

  private setError(error: Error): void {
    const { options } = this;
    this.transition({
      error,
      isLoading: false,
      isFetching: false,
      isError: true,
      isSuccess: false,
      errorUpdatedAt: Date.now(),
      failureCount: this.state.failureCount + 1,
    });
    this.scheduleRefetchInterval();
    runCallback('onError', () => options.onError?.(error));
    runCallback('onSettled', () => options.onSettled?.(undefined, error));
  }

  private writeData(data: T, isStale: boolean): void {
    this.transition({
      data,
      error: null,
      isSuccess: true,
      isError: false,
      isLoading: false,
      isFetching: false,
      isStale,
      dataUpdatedAt: Date.now(),
    });

    // Entries written straight into the cache never ran fetch(), so this is
    // their only chance to schedule the transition to stale; without it the
    // flip would be visible only to a getState() caller and never reach a
    // subscribed observer
    this.scheduleStaleUpdate();
    if (!this.refetchInterval) {
      this.scheduleRefetchInterval();
    }
  }

  setOptimisticData(
    updater: T | ((old: T | undefined) => T),
    markStale = false,
  ): void {
    if (this.disposed) {
      return;
    }

    const isUpdater = typeof updater === 'function';
    const hadData = this.state.data !== undefined;
    const data = isUpdater
      ? (updater as (old: T | undefined) => T)(this.state.data)
      : (updater as T);
    const hasDroppedFetch = this.dropActiveFetch();

    if (this.layers.length > 0) {
      this.hasMissedFetch ||= hasDroppedFetch;
      this.layers.push({
        update: isUpdater ? (updater as (old: T | undefined) => T) : () => data,
        isSettled: true,
      });
    }

    const isCompleteSeed =
      !isUpdater && !hadData && this.state.fetchCount === 0;
    this.writeData(
      data,
      markStale || hasDroppedFetch || (!isCompleteSeed && this.state.isStale),
    );

    if (
      hasDroppedFetch &&
      isUpdater &&
      !hadData &&
      this.hasEnabledObservers()
    ) {
      this.refetch().catch(() => undefined);
    }
  }

  _applyOptimisticUpdate(update: (old: T | undefined) => T): OptimisticUpdate {
    if (this.disposed) {
      return { commit: () => false, rollback: () => false };
    }

    const data = update(this.state.data);
    const hasDroppedFetch = this.dropActiveFetch();
    const layer: DataLayer<T> = { update, isSettled: false };
    this.stateBeforeLayers ??= this.state;
    this.hasMissedFetch ||= hasDroppedFetch;
    this.layers.push(layer);
    this.writeData(data, hasDroppedFetch || this.state.isStale);

    return {
      commit: () => {
        if (!this.layers.includes(layer)) {
          return false;
        }
        layer.isSettled = true;
        if (this.layers.every(({ isSettled }) => isSettled)) {
          this.clearLayers();
        } else {
          this.foldSettledLayers();
        }
        return this.takeMissedFetch();
      },
      rollback: () => {
        if (!this.layers.includes(layer)) {
          return false;
        }
        this.layers = this.layers.filter((other) => other !== layer);
        this.foldSettledLayers();
        this.replayLayers();
        return this.takeMissedFetch();
      },
    };
  }

  private takeMissedFetch(): boolean {
    if (this.layers.length > 0) {
      return false;
    }

    const hasMissedFetch = this.hasMissedFetch || this.activeFetch !== null;
    this.hasMissedFetch = false;
    if (this.dropActiveFetch()) {
      this.transition({ isFetching: false, isLoading: false, isStale: true });
    }
    return hasMissedFetch;
  }

  private clearLayers(): void {
    this.layers = [];
    this.stateBeforeLayers = null;
  }

  private foldSettledLayers(): void {
    while (this.layers[0]?.isSettled) {
      const layer = this.layers.shift()!;
      const base = this.stateBeforeLayers!;
      this.stateBeforeLayers = {
        ...base,
        data: this.applyLayer(base.data, layer),
        error: null,
        isSuccess: true,
        isError: false,
        dataUpdatedAt: Date.now(),
      };
    }
  }

  private replayLayers(): void {
    const base = this.stateBeforeLayers!;

    if (this.layers.length > 0) {
      this.transition({
        data: this.layers.reduce<T | undefined>(
          (data, layer) => this.applyLayer(data, layer),
          base.data,
        ),
      });
      return;
    }

    const { isFetching } = this.state;
    this.clearLayers();
    this.transition({
      data: base.data,
      error: isFetching ? null : base.error,
      isSuccess: base.isSuccess,
      isError: !isFetching && base.isError,
      isLoading: isFetching && base.data === undefined,
      dataUpdatedAt: base.dataUpdatedAt,
    });
    if (base.data !== undefined) {
      this.scheduleStaleUpdate();
    }
  }

  private applyLayer(data: T | undefined, layer: DataLayer<T>): T | undefined {
    try {
      return layer.update(data);
    } catch {
      return data;
    }
  }

  _adoptOptions(options: QueryConfig<T>): void {
    if (
      this.disposed ||
      (this.options.queryFn && this.isCurrent(this.source))
    ) {
      return;
    }

    this.setSource(options);
    if (this.state.data !== undefined) {
      this.scheduleStaleUpdate();
    } else if (options.initialData !== undefined) {
      this.state = createInitialState(options);
      this.notify();
    }
  }

  _matchDependencies(
    dependencies: unknown[],
    options: QueryConfig<T>,
  ): boolean {
    const previous = this.dependencies;
    this.dependencies = dependencies;

    if (this.disposed || !previous || isSameValue(previous, dependencies)) {
      return false;
    }

    this.dropActiveFetch();
    this.clearLayers();
    this.hasMissedFetch = false;
    this.setSource(options);
    this.state = createInitialState(options);
    this.notify();
    return true;
  }

  invalidate(): void {
    const active = this.activeFetch;
    if (active && !active.isSettling) {
      active.isOutdated = true;
    }

    this.transition({ isStale: true });

    if (!active) {
      this.fetchForObservers();
    }
  }

  cancel(): void {
    this.dropActiveFetch();
    this.dismissCallers();
    if (this.state.isFetching) {
      this.transition({ isFetching: false, isLoading: false });
    }
  }

  private scheduleRefetch(): void {
    if (this.options.refetchOnWindowFocus && isBrowser()) {
      window.addEventListener('focus', this.handleFocus);
    }

    if (this.options.refetchOnReconnect && isBrowser()) {
      window.addEventListener('online', this.handleReconnect);
    }
  }

  private scheduleRefetchInterval(): void {
    this.cancelRefetchInterval();

    if (
      !this.disposed &&
      this.hasObservers() &&
      this.options.refetchInterval &&
      this.options.refetchInterval > 0 &&
      this.options.refetchInterval <= MAX_TIMER_DELAY &&
      isBrowser()
    ) {
      this.refetchInterval = setInterval(() => {
        if (
          this.options.refetchIntervalInBackground ||
          document.visibilityState === 'visible'
        ) {
          this.fetchForObservers();
        }
      }, this.options.refetchInterval);
    }
  }

  private scheduleStaleUpdate(): void {
    if (this.staleTimeout) {
      clearTimeout(this.staleTimeout);
      this.staleTimeout = null;
    }

    const { staleTime } = this.options;
    if (
      !this.disposed &&
      staleTime &&
      staleTime > 0 &&
      staleTime <= MAX_TIMER_DELAY
    ) {
      const age = Date.now() - this.state.dataUpdatedAt;
      this.staleTimeout = scheduleTimer(
        () => {
          this.transition({ isStale: true });
        },
        Math.max(0, staleTime - age),
      );
    }
  }

  private cancelRefetchInterval(): void {
    if (this.refetchInterval) {
      clearInterval(this.refetchInterval);
      this.refetchInterval = null;
    }
  }

  private scheduleGarbageCollection(): void {
    if (this.gcTimeout) {
      clearTimeout(this.gcTimeout);
      this.gcTimeout = null;
    }

    const cacheTime = this.options.cacheTime ?? 5 * 60 * 1000;
    if (this.disposed || cacheTime > MAX_TIMER_DELAY) {
      return;
    }

    this.isEvictionDue = false;
    this.gcTimeout = runOutsideAngular(() =>
      scheduleTimer(() => {
        if (this.hasObservers()) {
          return;
        }
        this.isEvictionDue = this.callers.size > 0;
        if (!this.isEvictionDue) {
          this.evictionHandler?.();
          if (!this.evictionHandler) {
            this.destroy();
          }
        }
      }, cacheTime),
    );
  }

  private handleFocus = (): void => {
    if (this.options.refetchOnWindowFocus && this.isStaleNow()) {
      this.fetchForObservers();
    }
  };

  private handleReconnect = (): void => {
    if (this.options.refetchOnReconnect) {
      this.fetchForObservers();
    }
  };

  canBeGarbageCollected(now: number): boolean {
    const cacheTime = this.options.cacheTime ?? 5 * 60 * 1000;
    const lastAccessTime = Math.max(
      this.lastUsedAt,
      this.state.dataUpdatedAt,
      this.state.errorUpdatedAt,
    );
    return (
      this.observers.size === 0 &&
      this.callers.size === 0 &&
      now - lastAccessTime >= cacheTime
    );
  }

  hasObservers(): boolean {
    return this.observers.size > 0;
  }

  hasEnabledObservers(): boolean {
    return Array.from(this.observers).some(
      (observer) => observer.options.enabled !== false,
    );
  }

  setEvictionHandler(handler: () => void): void {
    this.evictionHandler = handler;
  }

  _setTaskSource(addPendingTask: () => (() => void) | undefined): void {
    this.addPendingTask = addPendingTask;
  }

  /**
   * The current state, with staleness evaluated as of now
   *
   * @returns A stale-corrected copy of the stored state
   *
   * @remarks
   * Pure. This used to assign the corrected state back and skip `notify()`, so
   * reading a query changed it and subscribed observers were never told. The
   * transition to stale is now scheduled wherever data is written, and this
   * only reports it.
   */
  getState(): QueryState<T> {
    return { ...this.state, isStale: this.isStaleNow() };
  }

  _dispose(): void {
    this.disposed = true;
    this.dropActiveFetch();
    this.destroy();
  }

  destroy(): void {
    this.cancelRefetchInterval();

    if (this.staleTimeout) {
      clearTimeout(this.staleTimeout);
      this.staleTimeout = null;
    }

    if (this.gcTimeout) {
      clearTimeout(this.gcTimeout);
    }

    this.isEvictionDue = false;
    this.activeFetch?.abortController.abort();
    if (this.activeFetch) {
      this.releaseTask(this.activeFetch);
    }
    this.dismissCallers();

    if (isBrowser()) {
      window.removeEventListener('focus', this.handleFocus);
      window.removeEventListener('online', this.handleReconnect);
    }
  }
}
