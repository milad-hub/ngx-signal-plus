import { computed, signal, untracked, WritableSignal } from '@angular/core';
import { InfiniteQueryResult } from './interfaces';
import { getGlobalQueryClient } from './global-query-client';
import { Query } from './query-cache';
import { InfiniteQueryOptions } from './query-types';
import { observeQuery } from './sp-query';

interface NextPageRequest {
  promise: Promise<void> | null;
  isActive: WritableSignal<boolean>;
}

const nextPageRequests = new WeakMap<object, NextPageRequest>();

function nextPageRequestOf(query: object): NextPageRequest {
  const request = nextPageRequests.get(query) ?? {
    promise: null,
    isActive: signal(false),
  };
  nextPageRequests.set(query, request);
  return request;
}

export function spInfiniteQuery<TData, TPageParam>(
  options: InfiniteQueryOptions<TData, TPageParam>,
): InfiniteQueryResult<TData> {
  const queryClient = getGlobalQueryClient();
  const { queryKey, queryFn, initialPageParam, enabled } = options;

  const getNextParam = (pages: TData[]): TPageParam | null | undefined =>
    options.getNextPageParam(pages[pages.length - 1], pages);

  const isLastPage = (pages: TData[]): boolean =>
    pages.length > 0 && (getNextParam(pages) ?? null) === null;

  const countCachedPages = (): number =>
    untracked(
      () => queryClient.getQueryCache().get<TData[]>(queryKey)?.getState().data,
    )?.length ?? 0;

  const loadPages = async (count: number): Promise<TData[]> => {
    const pages = [await queryFn(initialPageParam)];
    while (pages.length < count && !isLastPage(pages)) {
      pages.push(await queryFn(getNextParam(pages) as TPageParam));
    }
    return pages;
  };

  const { result, query } = observeQuery<TData[]>({
    queryKey,
    enabled,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: undefined,
    queryFn: () => loadPages(countCachedPages()),
  });
  const pages = computed(() => result.data() ?? []);

  const refetch = (): Promise<void> =>
    queryClient._whenSettled(result.refetch());

  const loadNextPage = async (
    target: Query<TData[]>,
    request: NextPageRequest,
  ): Promise<void> => {
    const readPages = (): TData[] => target.getState().data ?? [];

    if (readPages().length === 0) {
      request.isActive.set(true);
      await target.refetch();
      return;
    }
    if (target.getState().isFetching) {
      request.isActive.set(true);
      await target.refetch().catch(() => undefined);
    }
    if (isLastPage(readPages())) {
      return;
    }
    request.isActive.set(true);
    await target._fetchWith(async () => {
      const loaded = readPages();
      const param = getNextParam(loaded) as TPageParam;
      return [...loaded, await queryFn(param)];
    });
  };

  const fetchNextPage = (): Promise<void> => {
    const target = query();
    const request = nextPageRequestOf(target);

    if (!request.promise || !target.getState().isFetching) {
      const promise = loadNextPage(target, request).finally(() => {
        if (request.promise === promise) {
          request.promise = null;
          request.isActive.set(false);
        }
      });
      request.promise = promise;
    }
    return queryClient._whenSettled(request.promise);
  };

  return {
    pages,
    error: result.error,
    isLoading: result.isLoading,
    isFetching: result.isFetching,
    isFetchingNextPage: computed(
      () => result.isFetching() && nextPageRequestOf(query()).isActive(),
    ),
    hasNextPage: computed(
      () => pages()[pages().length - 1] === undefined || !isLastPage(pages()),
    ),
    refetch,
    fetchNextPage: () => untracked(fetchNextPage),
    destroy: result.destroy,
  };
}

export function createInfiniteQuery<TData, TPageParam>(
  queryKey: string[],
  queryFn: (pageParam: TPageParam) => Promise<TData>,
  options: Omit<
    InfiniteQueryOptions<TData, TPageParam>,
    'queryKey' | 'queryFn'
  >,
): InfiniteQueryResult<TData> {
  return spInfiniteQuery({
    ...options,
    queryKey,
    queryFn,
  });
}
