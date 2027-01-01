import { NgZone, signal } from '@angular/core';
import {
  fakeAsync,
  flushMicrotasks,
  TestBed,
  tick,
} from '@angular/core/testing';
import { setGlobalQueryClient } from './global-query-client';
import { QueryClient } from './query-client';
import { InfiniteQueryOptions } from './query-types';
import { spInfiniteQuery } from './sp-infinite-query';
import { spMutation } from './sp-mutation';
import { spQuery } from './sp-query';

interface Gate<T> {
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

const createGates = <T>() => {
  const gates: Gate<T>[] = [];
  const request = (): Promise<T> =>
    new Promise<T>((resolve, reject) => gates.push({ resolve, reject }));
  return { gates, request };
};

describe('query edge cases', () => {
  let client: QueryClient;

  beforeEach(() => {
    client = new QueryClient();
    setGlobalQueryClient(client);
  });

  afterEach(() => {
    client._dispose();
    setGlobalQueryClient(new QueryClient());
  });

  it('leaves the Angular zone stable while its timers wait', async () => {
    const zone = TestBed.inject(NgZone);
    let isStale = (): boolean => false;
    let staleInZone = false;
    zone.run(() => {
      const inZone = new QueryClient();
      setGlobalQueryClient(inZone);
      const query = spQuery({
        queryKey: ['zone'],
        queryFn: async () => 1,
        staleTime: 60,
      });
      isStale = query.isStale;
      spQuery({
        queryKey: ['zone', 'closed'],
        queryFn: async () => 1,
      }).destroy();
      client = inZone;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(zone.hasPendingMacrotasks).toBe(false);
    expect(isStale()).toBe(false);

    const subscription = zone.onMicrotaskEmpty.subscribe(() => {
      staleInZone ||= isStale();
    });
    await new Promise((resolve) => setTimeout(resolve, 80));
    subscription.unsubscribe();
    expect(staleInZone).toBe(true);
  });

  it('keeps polling after a failed first fetch', fakeAsync(() => {
    let calls = 0;
    const query = spQuery({
      queryKey: ['poll'],
      queryFn: async () => {
        calls++;
        throw new Error('down');
      },
      refetchInterval: 100,
      refetchIntervalInBackground: true,
    });
    tick(250);
    expect(calls).toBe(3);
    query.destroy();
    tick(250);
    expect(calls).toBe(3);
  }));

  it('resumes polling for a new subscriber with fresh data', fakeAsync(() => {
    let calls = 0;
    const open = () =>
      spQuery({
        queryKey: ['poll'],
        queryFn: async () => ++calls,
        staleTime: 60000,
        refetchInterval: 100,
        refetchIntervalInBackground: true,
      });
    const first = open();
    flushMicrotasks();
    first.destroy();
    const second = open();
    tick(100);
    expect(calls).toBe(2);
    second.destroy();
  }));

  it('refetches on focus only when the data is stale', fakeAsync(() => {
    let calls = 0;
    const query = spQuery({
      queryKey: ['focus'],
      queryFn: async () => ++calls,
      staleTime: 1000,
    });
    flushMicrotasks();
    window.dispatchEvent(new Event('focus'));
    flushMicrotasks();
    expect(calls).toBe(1);
    tick(1001);
    window.dispatchEvent(new Event('focus'));
    flushMicrotasks();
    expect(calls).toBe(2);
    query.destroy();
  }));

  it('reports stale data with the default staleTime', fakeAsync(() => {
    const query = spQuery({ queryKey: ['stale'], queryFn: async () => 1 });
    tick(1);
    expect(query.isStale()).toBe(true);
    expect(client.getQueryState(['stale'])?.isStale).toBe(true);
    query.destroy();
  }));

  it('counts cacheTime from the last use', fakeAsync(() => {
    const query = spQuery({
      queryKey: ['old'],
      queryFn: async () => 1,
      cacheTime: 100,
    });
    tick(500);
    query.destroy();
    tick(50);
    client.getQueryCache().gc();
    expect(client.getQueryData(['old']) as unknown).toBe(1);
    tick(50);
    expect(client.getQueryData(['old'])).toBeUndefined();
  }));

  describe('rejections that are not errors', () => {
    it('become an Error in state and callbacks', async () => {
      const onError = jasmine.createSpy('onError');
      const retry = jasmine.createSpy('retry').and.returnValue(false);
      const query = spQuery({
        queryKey: ['text'],
        queryFn: () => Promise.reject('offline'),
        enabled: false,
        retry,
        onError,
      });
      await expectAsync(query.refetch()).toBeRejectedWith('offline');
      const expected = new Error('offline');
      expect(query.error()).toEqual(expected);
      expect(onError).toHaveBeenCalledOnceWith(expected);
      expect(retry).toHaveBeenCalledOnceWith(1, expected);

      const mutation = spMutation({
        mutationFn: () => Promise.reject('offline'),
      });
      await expectAsync(mutation.mutate(undefined)).toBeRejectedWith('offline');
      expect(mutation.error()).toEqual(expected);
    });
  });

  it('returns a copy from getQueryState()', () => {
    client.setDefaultOptions({ staleTime: 60000 });
    client.setQueryData(['copy'], 'a');
    client.getQueryState(['copy'])!.data = 'changed';
    expect(client.getQueryData(['copy']) as unknown).toBe('a');
  });

  it('shows placeholderData while loading and never caches it', fakeAsync(() => {
    const { gates, request } = createGates<string>();
    const query = spQuery({
      queryKey: ['placeholder'],
      queryFn: request,
      placeholderData: () => 'loading',
    });
    expect(query.data()).toBe('loading');
    expect(query.isLoading()).toBe(true);
    expect(client.getQueryData(['placeholder'])).toBeUndefined();
    gates[0].resolve('ready');
    flushMicrotasks();
    expect(query.data()).toBe('ready');
    query.destroy();
  }));

  it('keeps the reference of data that did not change', fakeAsync(() => {
    const open = (key: string, structuralSharing?: boolean) =>
      spQuery({
        queryKey: [key],
        queryFn: async () => ({ list: [{ id: 1 }] }),
        ...(structuralSharing === undefined ? {} : { structuralSharing }),
      });
    const shared = open('shared');
    const separate = open('separate', false);
    flushMicrotasks();
    const before = [shared.data(), separate.data()];
    shared.refetch();
    separate.refetch();
    flushMicrotasks();
    expect(shared.data()).toBe(before[0]);
    expect(separate.data()).not.toBe(before[1]);
    shared.destroy();
    separate.destroy();
  }));

  it('accepts a typed optimistic updater', fakeAsync(() => {
    client.setQueryData(['todos'], [{ title: 'a' }]);
    const add = spMutation({
      mutationFn: async (title: string) => title,
      optimisticUpdate: {
        queryKey: ['todos'],
        updater: (current: { title: string }[] = [], title) => [
          ...current,
          { title },
        ],
      },
    });
    add.mutate('b');
    expect(client.getQueryData(['todos']) as unknown).toEqual([
      { title: 'a' },
      { title: 'b' },
    ]);
    flushMicrotasks();
  }));

  describe('spInfiniteQuery', () => {
    const open = (
      options: Partial<InfiniteQueryOptions<string, number>> = {},
    ) =>
      spInfiniteQuery<string, number>({
        queryKey: ['feed'],
        queryFn: async (page) => `page ${page}`,
        initialPageParam: 1,
        getNextPageParam: (_, pages) =>
          pages.length < 3 ? pages.length + 1 : null,
        ...options,
      });

    it('reloads every loaded page on refetch and invalidation', fakeAsync(() => {
      let version = 1;
      const feed = open({ queryFn: async (page) => `v${version} ${page}` });
      flushMicrotasks();
      feed.fetchNextPage();
      flushMicrotasks();
      expect(feed.pages()).toEqual(['v1 1', 'v1 2']);

      version = 2;
      feed.refetch();
      flushMicrotasks();
      expect(feed.pages()).toEqual(['v2 1', 'v2 2']);

      version = 3;
      client.invalidateQueries(['feed']);
      flushMicrotasks();
      expect(feed.pages()).toEqual(['v3 1', 'v3 2']);
      feed.destroy();
    }));

    it('shares pages and the next page request on one key', fakeAsync(() => {
      const params: number[] = [];
      const queryFn = async (page: number) => {
        params.push(page);
        return `page ${page}`;
      };
      const left = open({ queryFn });
      const right = open({ queryFn });
      flushMicrotasks();
      left.fetchNextPage();
      right.fetchNextPage();
      expect(right.isFetchingNextPage()).toBe(true);
      flushMicrotasks();
      expect(params).toEqual([1, 2]);
      expect(right.pages()).toEqual(['page 1', 'page 2']);
      expect(right.isFetchingNextPage()).toBe(false);
      left.destroy();
      right.destroy();
    }));

    it('ends at a null next page', fakeAsync(() => {
      const feed = open({ getNextPageParam: () => null });
      flushMicrotasks();
      expect(feed.hasNextPage()).toBe(false);
      feed.fetchNextPage();
      flushMicrotasks();
      expect(feed.pages()).toEqual(['page 1']);
      feed.destroy();
    }));

    it('waits for a reload before it adds a page', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const feed = open({ queryFn: request });
      gates[0].resolve('old 1');
      flushMicrotasks();
      feed.refetch();
      feed.fetchNextPage();
      expect(gates.length).toBe(2);
      gates[1].resolve('new 1');
      flushMicrotasks();
      gates[2].resolve('new 2');
      flushMicrotasks();
      expect(feed.pages()).toEqual(['new 1', 'new 2']);
      feed.destroy();
    }));

    it('reloads after the next page when refetched meanwhile', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const feed = open({ queryFn: request, enabled: false });
      feed.refetch();
      gates[0].resolve('old 1');
      flushMicrotasks();
      feed.fetchNextPage();
      let isReloaded = false;
      feed.refetch().then(() => (isReloaded = true));
      gates[1].resolve('old 2');
      flushMicrotasks();
      expect(isReloaded).toBe(false);
      expect(gates.length).toBe(3);
      gates[2].resolve('new 1');
      flushMicrotasks();
      gates[3].resolve('new 2');
      flushMicrotasks();
      expect(isReloaded).toBe(true);
      expect(feed.pages()).toEqual(['new 1', 'new 2']);
      expect(feed.isFetching()).toBe(false);
      feed.destroy();
    }));

    it('reloads every page when refetched while the next one retries', fakeAsync(() => {
      let version = 'old';
      let failures = 1;
      client.setDefaultOptions({ retry: 1, retryDelay: 100 });
      const feed = open({
        queryFn: async (page) => {
          if (page === 2 && failures-- > 0) {
            throw new Error('down');
          }
          return `${version} ${page}`;
        },
      });
      flushMicrotasks();
      feed.fetchNextPage();
      flushMicrotasks();
      version = 'new';
      feed.refetch();
      tick(100);
      expect(feed.pages()).toEqual(['new 1', 'new 2']);
      feed.destroy();
    }));

    it('drops a page that arrives after the pages were replaced', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const feed = open({ queryFn: request });
      gates[0].resolve('a');
      flushMicrotasks();
      feed.fetchNextPage();
      client.setQueryData(['feed'], ['x']);
      feed.fetchNextPage();
      expect(gates.length).toBe(3);
      gates[1].resolve('late');
      gates[2].resolve('y');
      flushMicrotasks();
      expect(feed.pages()).toEqual(['x', 'y']);
      feed.destroy();
    }));

    it('keeps its pages when the next one fails', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const feed = open({ queryFn: request });
      gates[0].resolve('a');
      flushMicrotasks();
      let failure: unknown;
      feed.fetchNextPage().catch((error) => (failure = error));
      gates[1].reject('offline');
      flushMicrotasks();
      expect(failure).toBe('offline');
      expect(feed.pages()).toEqual(['a']);
      expect(feed.error()).toEqual(new Error('offline'));
      expect(feed.isFetchingNextPage()).toBe(false);
      feed.destroy();
    }));

    it('follows a signal in its key', fakeAsync(() => {
      const user = signal(1);
      const feed = TestBed.runInInjectionContext(() =>
        open({
          queryKey: ['feed', user],
          queryFn: async () => `user ${user()}`,
        }),
      );
      flushMicrotasks();
      user.set(2);
      TestBed.flushEffects();
      flushMicrotasks();
      expect(feed.pages()).toEqual(['user 2']);
      feed.destroy();
    }));
  });

  describe('prefetchQuery', () => {
    it('does not request data that is still fresh', async () => {
      const queryFn = jasmine.createSpy('queryFn').and.resolveTo('data');
      const options = { queryKey: ['warm'], queryFn, staleTime: 60_000 };
      await client.prefetchQuery(['warm'], options);
      await client.prefetchQuery(['warm'], options);
      expect(queryFn).toHaveBeenCalledTimes(1);

      client.invalidateQueries(['warm']);
      await client.prefetchQuery(['warm'], options);
      expect(queryFn).toHaveBeenCalledTimes(2);
    });

    it('requests stale data again', async () => {
      const queryFn = jasmine.createSpy('queryFn').and.resolveTo('data');
      const options = { queryKey: ['cold'], queryFn };
      await client.prefetchQuery(['cold'], options);
      await new Promise((resolve) => setTimeout(resolve, 5));
      await client.prefetchQuery(['cold'], options);
      expect(queryFn).toHaveBeenCalledTimes(2);
    });

    it('keeps the default options for a seeded key', async () => {
      client.setDefaultOptions({ retry: 1, retryDelay: 1 });
      client.setQueryData(['seeded'], 'seed');
      let calls = 0;
      await client.prefetchQuery(['seeded'], {
        queryKey: ['seeded'],
        queryFn: async () => {
          calls += 1;
          if (calls === 1) {
            throw new Error('first');
          }
          return 'data';
        },
      });
      expect(calls).toBe(2);
      expect(client.getQueryData<string>(['seeded'])).toBe('data');
    });
  });

  it('prefetches again after a result of undefined', async () => {
    const queryFn = jasmine.createSpy('queryFn').and.resolveTo(undefined);
    const wait = () => new Promise((resolve) => setTimeout(resolve, 5));
    const options = { queryKey: ['empty'], queryFn };
    await client.prefetchQuery(['empty'], options);
    await wait();
    await client.prefetchQuery(['empty'], options);
    expect(queryFn).toHaveBeenCalledTimes(2);

    const kept = { queryKey: ['kept'], queryFn, staleTime: 60_000 };
    await client.prefetchQuery(['kept'], kept);
    await wait();
    await client.prefetchQuery(['kept'], kept);
    expect(queryFn).toHaveBeenCalledTimes(3);
  });
});
