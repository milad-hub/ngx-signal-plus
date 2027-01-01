import { fakeAsync, flush, flushMicrotasks, tick } from '@angular/core/testing';
import { _setServerModeForTesting } from '../utils/platform';
import {
  getGlobalQueryClient,
  setGlobalQueryClient,
} from './global-query-client';
import { Query, QueryCache } from './query-cache';
import { QueryClient } from './query-client';
import { QueryObserver, QueryOptions } from './query-types';
import { spQuery } from './sp-query';

describe('QueryCache', () => {
  let queryCache: QueryCache;

  beforeEach(() => {
    queryCache = new QueryCache();
  });

  afterEach(() => {
    queryCache.gc();
  });

  it('should create a query cache', () => {
    expect(queryCache).toBeDefined();
  });

  it('should set and get queries', () => {
    const queryKey = ['test'];
    const options: QueryOptions = {
      queryKey,
      queryFn: async () => ({ data: 'test' }),
    };
    const query = new Query(queryKey, options);
    queryCache.set(queryKey, query);
    const retrievedQuery = queryCache.get(queryKey);
    expect(retrievedQuery).toBe(query);
  });

  it('should delete queries', () => {
    const queryKey = ['test'];
    const options: QueryOptions = {
      queryKey,
      queryFn: async () => ({ data: 'test' }),
    };
    const query = new Query(queryKey, options);
    queryCache.set(queryKey, query);
    expect(queryCache.get(queryKey)).toBe(query);
    queryCache.delete(queryKey);
    expect(queryCache.get(queryKey)).toBeUndefined();
  });

  it('should evict zero-cache-time queries and allow recreation', fakeAsync(() => {
    const queryKey = ['zero-cache'];
    const options: QueryOptions = {
      queryKey,
      queryFn: async () => ({ data: 'test' }),
      cacheTime: 0,
      enabled: false,
    };
    const query = new Query(queryKey, options);
    queryCache.set(queryKey, query);
    const unsubscribe = query.subscribe({
      options,
      onStateUpdate: jasmine.createSpy('onStateUpdate'),
    });

    unsubscribe();
    tick(0);

    expect(queryCache.get(queryKey)).toBeUndefined();
    expect(queryCache.getStats().totalQueries).toBe(0);

    const replacement = new Query(queryKey, options);
    queryCache.set(queryKey, replacement);
    expect(queryCache.get(queryKey)).toBe(replacement);
    replacement.destroy();
  }));

  it('should invalidate queries', async () => {
    const queryKey = ['test'];
    let callCount = 0;
    const options: QueryOptions<{ count: number }> = {
      queryKey,
      queryFn: async () => {
        callCount++;
        return { count: callCount };
      },
    };
    const query = new Query(queryKey, options);
    queryCache.set(queryKey, query);
    const observer: QueryObserver<{ count: number }> = {
      options,
      onStateUpdate: jasmine.createSpy('onStateUpdate'),
    };
    const unsubscribe = query.subscribe(observer);
    await query.fetch();
    expect(callCount).toBe(1);
    queryCache.invalidate(queryKey);
    await new Promise((resolve) => setTimeout(resolve, 100));
    unsubscribe();
  });

  it('should invalidate all queries', async () => {
    const queryKey1 = ['test1'];
    const queryKey2 = ['test2'];
    const options1: QueryOptions = {
      queryKey: queryKey1,
      queryFn: async () => ({ data: 'test1' }),
    };
    const options2: QueryOptions = {
      queryKey: queryKey2,
      queryFn: async () => ({ data: 'test2' }),
    };
    const query1 = new Query(queryKey1, options1);
    const query2 = new Query(queryKey2, options2);
    queryCache.set(queryKey1, query1);
    queryCache.set(queryKey2, query2);
    const observer1 = {
      options: options1,
      onStateUpdate: jasmine.createSpy('onStateUpdate1'),
    };
    const observer2 = {
      options: options2,
      onStateUpdate: jasmine.createSpy('onStateUpdate2'),
    };
    const unsub1 = query1.subscribe(observer1);
    const unsub2 = query2.subscribe(observer2);
    const initialCalls1 = (
      observer1.onStateUpdate as jasmine.Spy
    ).calls.count();
    const initialCalls2 = (
      observer2.onStateUpdate as jasmine.Spy
    ).calls.count();
    queryCache.invalidateAll();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      (observer1.onStateUpdate as jasmine.Spy).calls.count(),
    ).toBeGreaterThan(initialCalls1);
    expect(
      (observer2.onStateUpdate as jasmine.Spy).calls.count(),
    ).toBeGreaterThan(initialCalls2);
    expect(query1.getState().fetchCount).toBeGreaterThan(0);
    expect(query2.getState().fetchCount).toBeGreaterThan(0);
    unsub1();
    unsub2();
  });

  it('should provide stats', () => {
    const queryKey1 = ['test1'];
    const queryKey2 = ['test2'];
    const options: QueryOptions = {
      queryKey: queryKey1,
      queryFn: async () => ({ data: 'test' }),
    };
    const query1 = new Query(queryKey1, options);
    const query2 = new Query(queryKey2, options);
    queryCache.set(queryKey1, query1);
    queryCache.set(queryKey2, query2);
    const stats = queryCache.getStats();
    expect(stats.totalQueries).toBe(2);
    expect(stats.activeQueries).toBe(0);
    expect(stats.gcReadyQueries).toBe(0);
  });

  it('should schedule garbage collection', () => {
    jasmine.clock().install();
    spyOn(queryCache, 'gc').and.callThrough();
    queryCache.scheduleGC();
    jasmine.clock().tick(60000);
    expect(queryCache.gc).toHaveBeenCalled();
    jasmine.clock().uninstall();
  });
});

describe('Query', () => {
  let query: Query<{ data: string }>;
  let options: QueryOptions<{ data: string }>;

  beforeEach(() => {
    options = {
      queryKey: ['test'],
      queryFn: async () => ({ data: 'test' }),
    };
    query = new Query(['test'], options);
  });

  it('should create a query with initial state', () => {
    const state = query.getState();
    expect(state.isIdle).toBe(true);
    expect(state.isLoading).toBe(false);
    expect(state.isFetching).toBe(false);
    expect(state.data).toBeUndefined();
    expect(state.error).toBeNull();
  });

  it('should fetch data successfully', async () => {
    const result = await query.fetch();
    expect(result).toEqual({ data: 'test' });
    const state = query.getState();
    expect(state.isSuccess).toBe(true);
    expect(state.data).toEqual({ data: 'test' });
    expect(state.error).toBeNull();
  });

  it('should handle fetch errors', async () => {
    const errorOptions: QueryOptions = {
      queryKey: ['error'],
      queryFn: async () => {
        throw new Error('Fetch failed');
      },
    };
    const errorQuery = new Query(['error'], errorOptions);
    try {
      await errorQuery.fetch();
      fail('Should have thrown an error');
    } catch (error) {
      expect(error).toEqual(new Error('Fetch failed'));
    }
    const state = errorQuery.getState();
    expect(state.isError).toBe(true);
    expect(state.error).toEqual(new Error('Fetch failed'));
  });

  it('should handle retry logic', async () => {
    let attempts = 0;
    const errorOptions: QueryOptions = {
      queryKey: ['retry'],
      queryFn: async () => {
        attempts++;
        if (attempts < 3) {
          throw new Error(`Attempt ${attempts} failed`);
        }
        return { success: true };
      },
      retry: 3,
      retryDelay: 10,
    };
    const retryQuery = new Query(['retry'], errorOptions);
    const result = await retryQuery.fetch();
    expect(result).toEqual({ success: true });
    expect(attempts).toBe(3);
  });

  it('should notify observers on state changes', async () => {
    const observer: QueryObserver<{ data: string }> = {
      options: options as QueryOptions<{ data: string }>,
      onStateUpdate: jasmine.createSpy('onStateUpdate'),
    };
    const unsubscribe = query.subscribe(observer);
    await query.fetch();
    expect(observer.onStateUpdate).toHaveBeenCalled();
    unsubscribe();
  });

  it('should handle multiple observers', async () => {
    const observer1: QueryObserver<{ data: string }> = {
      options: options as QueryOptions<{ data: string }>,
      onStateUpdate: jasmine.createSpy('onStateUpdate1'),
    };
    const observer2: QueryObserver<{ data: string }> = {
      options: options as QueryOptions<{ data: string }>,
      onStateUpdate: jasmine.createSpy('onStateUpdate2'),
    };
    const unsub1 = query.subscribe(observer1);
    const unsub2 = query.subscribe(observer2);
    await query.fetch();
    expect(observer1.onStateUpdate).toHaveBeenCalled();
    expect(observer2.onStateUpdate).toHaveBeenCalled();
    unsub1();
    unsub2();
  });

  it('should keep polling while another observer remains', fakeAsync(() => {
    let calls = 0;
    const intervalOptions: QueryOptions<{ data: string }> = {
      queryKey: ['interval'],
      queryFn: async () => ({ data: `${++calls}` }),
      refetchInterval: 10,
    };
    const intervalQuery = new Query(['interval'], intervalOptions);
    const observer1 = {
      options: intervalOptions,
      onStateUpdate: jasmine.createSpy('onStateUpdate1'),
    };
    const observer2 = {
      options: intervalOptions,
      onStateUpdate: jasmine.createSpy('onStateUpdate2'),
    };
    const unsubscribeFirst = intervalQuery.subscribe(observer1);
    const unsubscribeSecond = intervalQuery.subscribe(observer2);

    flushMicrotasks();
    unsubscribeFirst();
    tick(10);
    flushMicrotasks();

    expect(calls).toBe(2);
    unsubscribeSecond();
    intervalQuery.destroy();
  }));

  it('should not automatically refetch a disabled observer', fakeAsync(() => {
    let calls = 0;
    const disabledOptions: QueryOptions<{ data: string }> = {
      queryKey: ['disabled-observer'],
      queryFn: async () => ({ data: `${++calls}` }),
      enabled: false,
      refetchInterval: 10,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    };
    const disabledQuery = new Query(['disabled-observer'], disabledOptions);
    const unsubscribe = disabledQuery.subscribe({
      options: disabledOptions,
      onStateUpdate: jasmine.createSpy('onStateUpdate'),
    });

    disabledQuery.refetch();
    flushMicrotasks();
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    tick(10);
    flushMicrotasks();

    expect(calls).toBe(1);
    unsubscribe();
    disabledQuery.destroy();
  }));

  it('should invalidate and refetch', async () => {
    let callCount = 0;
    const options: QueryOptions = {
      queryKey: ['invalidate'],
      queryFn: async () => {
        callCount++;
        return { count: callCount };
      },
    };
    const invalidateQuery = new Query(['invalidate'], options);
    await invalidateQuery.fetch();
    expect(callCount).toBe(1);
    const observer = {
      options,
      onStateUpdate: jasmine.createSpy('onStateUpdate'),
    };
    const unsubscribe = invalidateQuery.subscribe(observer);
    invalidateQuery.invalidate();
    await new Promise((resolve) => setTimeout(resolve, 100));
    unsubscribe();
  });

  it('should handle refetch', async () => {
    let callCount = 0;
    const options: QueryOptions = {
      queryKey: ['refetch'],
      queryFn: async () => {
        callCount++;
        return { count: callCount };
      },
    };
    const refetchQuery = new Query(['refetch'], options);
    await refetchQuery.fetch();
    expect(callCount).toBe(1);
    await refetchQuery.refetch();
    expect(callCount).toBe(2);
  });

  it('should handle abort on destroy', () => {
    const abortOptions: QueryOptions = {
      queryKey: ['abort'],
      queryFn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        return { data: 'should not reach' };
      },
    };
    const abortQuery = new Query(['abort'], abortOptions);
    const fetchPromise = abortQuery.fetch();
    abortQuery.destroy();
    expect(() => fetchPromise).not.toThrow();
  });
});

describe('Query - SSR Safety', () => {
  it('should handle query creation with refetch options enabled', () => {
    const options: QueryOptions = {
      queryKey: ['ssr-test'],
      queryFn: async () => ({ data: 'test' }),
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    };
    expect(() => {
      const query = new Query(['ssr-test'], options);
      query.destroy();
    }).not.toThrow();
  });

  it('should safely handle event listener registration and cleanup', () => {
    const options: QueryOptions = {
      queryKey: ['event-listeners'],
      queryFn: async () => ({ data: 'test' }),
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    };

    const query = new Query(['event-listeners'], options);
    const observer = {
      options,
      onStateUpdate: jasmine.createSpy('onStateUpdate'),
    };
    expect(() => {
      const unsubscribe = query.subscribe(observer);
      unsubscribe();
    }).not.toThrow();
    expect(() => query.destroy()).not.toThrow();
  });

  it('should handle multiple subscriptions and cleanups safely', () => {
    const options: QueryOptions = {
      queryKey: ['multiple-subs'],
      queryFn: async () => ({ data: 'test' }),
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    };
    const query = new Query(['multiple-subs'], options);
    const observer1 = {
      options,
      onStateUpdate: jasmine.createSpy('onStateUpdate1'),
    };
    const observer2 = {
      options,
      onStateUpdate: jasmine.createSpy('onStateUpdate2'),
    };
    const unsub1 = query.subscribe(observer1);
    const unsub2 = query.subscribe(observer2);
    expect(() => {
      unsub1();
      unsub2();
      query.destroy();
    }).not.toThrow();
  });

  it('should handle destroy without crashing when window events are configured', () => {
    const options: QueryOptions = {
      queryKey: ['destroy-test'],
      queryFn: async () => ({ data: 'test' }),
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    };
    const query = new Query(['destroy-test'], options);
    const observer = {
      options,
      onStateUpdate: jasmine.createSpy('onStateUpdate'),
    };
    query.subscribe(observer);
    expect(() => query.destroy()).not.toThrow();
    expect(() => query.destroy()).not.toThrow();
  });

  describe('timers on the server', () => {
    const wait = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));

    beforeEach(() => {
      _setServerModeForTesting(true);
      setGlobalQueryClient(new QueryClient());
    });

    afterEach(() => _setServerModeForTesting(false));

    it('should not hold a zone that waits for pending timers', fakeAsync(() => {
      const query = spQuery({
        queryKey: ['ssr'],
        queryFn: async () => 'value',
        staleTime: 5000,
        cacheTime: 5000,
      });
      flushMicrotasks();
      expect(query.data()).toBe('value');
      query.destroy();
      expect(flush()).toBe(0);
    }));

    it('should tell observers when staleTime has passed', async () => {
      const query = spQuery({
        queryKey: ['ssr-stale'],
        queryFn: async () => 'value',
        staleTime: 30,
      });
      await wait(5);
      expect(query.isStale()).toBe(false);
      await wait(60);
      expect(query.isStale()).toBe(true);
      query.destroy();
    });

    it('should not reuse an expired query for the same key', async () => {
      const create = (value: string) =>
        spQuery({
          queryKey: ['ssr-expired'],
          queryFn: async () => value,
          staleTime: 60000,
          cacheTime: 0,
        });
      const first = create('first');
      await wait(5);
      first.destroy();
      await wait(20);

      const second = create('second');
      await wait(5);
      expect(second.data()).toBe('second');
      second.destroy();
    });

    it('should evict a disabled query after it is unsubscribed', async () => {
      const query = spQuery({
        queryKey: ['ssr-disabled'],
        queryFn: async () => 'value',
        enabled: false,
        cacheTime: 0,
      });
      expect(getGlobalQueryClient().getStats().totalQueries).toBe(1);
      query.destroy();
      await wait(20);
      expect(getGlobalQueryClient().getStats().totalQueries).toBe(0);
    });
  });

  describe('durations longer than a timer can hold', () => {
    let queryCache: QueryCache;

    beforeEach(() => {
      queryCache = new QueryCache();
    });

    const wait = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));

    [Infinity, 30 * 24 * 60 * 60 * 1000].forEach((duration) => {
      it(`should keep data fresh and cached for ${duration} ms`, async () => {
        const options: QueryOptions<string> = {
          queryKey: ['long'],
          queryFn: async () => 'value',
          staleTime: duration,
          cacheTime: duration,
        };
        const query = new Query<string>(['long'], options);
        queryCache.set(['long'], query);
        const unsubscribe = query.subscribe({
          options,
          onStateUpdate: () => undefined,
        });
        await wait(20);
        expect(query.getState().isStale).toBe(false);

        unsubscribe();
        await wait(20);
        expect(queryCache.get(['long'])).toBe(query);
        query.destroy();
      });
    });

    it('should not poll when refetchInterval is Infinity', async () => {
      const queryFn = jasmine.createSpy('queryFn').and.resolveTo('value');
      const options: QueryOptions<string> = {
        queryKey: ['poll'],
        queryFn,
        refetchInterval: Infinity,
        refetchIntervalInBackground: true,
      };
      const query = new Query<string>(['poll'], options);
      query.subscribe({ options, onStateUpdate: () => undefined });
      await wait(40);
      expect(queryFn).toHaveBeenCalledTimes(1);
      query.destroy();
    });
  });
});
