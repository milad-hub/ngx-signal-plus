import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueryClient } from './query-client';
import { setGlobalQueryClient } from './global-query-client';
import { createDependentQuery, createQuery, spQuery } from './sp-query';

describe('spQuery', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    queryClient = new QueryClient();
    setGlobalQueryClient(queryClient);
  });

  afterEach(() => {
    queryClient.clear();
    setGlobalQueryClient(new QueryClient());
  });

  it('should create a query with basic options', (done) => {
    const testData = { message: 'Hello World' };
    const query = spQuery({
      queryKey: ['test'],
      queryFn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return testData;
      },
    });
    expect(query).toBeDefined();
    expect(query.data).toBeDefined();
    expect(query.isLoading).toBeDefined();
    expect(query.isFetching).toBeDefined();
    expect(query.error).toBeDefined();
    expect(query.refetch).toBeDefined();
    expect(query.invalidate).toBeDefined();
    expect(query.destroy).toBeDefined();
    setTimeout(() => {
      expect(query.data()).toEqual(testData);
      expect(query.isLoading()).toBe(false);
      expect(query.isSuccess()).toBe(true);
      expect(query.error()).toBeNull();
      done();
    }, 50);
  });

  it('should handle query errors', (done) => {
    const errorMessage = 'Query failed';
    const query = spQuery({
      queryKey: ['error'],
      queryFn: async () => {
        throw new Error(errorMessage);
      },
    });
    setTimeout(() => {
      expect(query.isError()).toBe(true);
      expect(query.error()).toEqual(new Error(errorMessage));
      expect(query.isLoading()).toBe(false);
      done();
    }, 50);
  });

  it('should support refetch', (done) => {
    let callCount = 0;
    const query = spQuery({
      queryKey: ['refetch'],
      queryFn: async () => {
        callCount++;
        return { count: callCount };
      },
    });
    setTimeout(async () => {
      expect(query.data()).toEqual({ count: 1 });
      await query.refetch();
      expect(query.data()).toEqual({ count: 2 });
      done();
    }, 50);
  });

  it('should support invalidate', (done) => {
    let callCount = 0;
    const query = spQuery({
      queryKey: ['invalidate'],
      queryFn: async () => {
        callCount++;
        return { count: callCount };
      },
    });
    setTimeout(() => {
      expect(query.data()).toEqual({ count: 1 });
      query.invalidate();
      setTimeout(() => {
        expect(query.data()).toEqual({ count: 1 });
        done();
      }, 50);
    }, 50);
  });

  it('should handle enabled option (boolean)', (done) => {
    const query = spQuery({
      queryKey: ['disabled'],
      queryFn: async () => ({ data: 'should not fetch' }),
      enabled: false,
    });
    setTimeout(() => {
      expect(query.data()).toBeUndefined();
      expect(query.isIdle()).toBe(true);
      done();
    }, 50);
  });

  it('should honor a default disabled option', (done) => {
    queryClient = new QueryClient({ defaultOptions: { enabled: false } });
    setGlobalQueryClient(queryClient);
    let calls = 0;
    const query = spQuery({
      queryKey: ['default-disabled'],
      queryFn: async () => ({ calls: ++calls }),
    });

    setTimeout(async () => {
      expect(calls).toBe(0);
      expect(query.data()).toBeUndefined();
      await query.refetch();
      expect(query.data()).toEqual({ calls: 1 });
      query.destroy();
      done();
    }, 10);
  });

  it('should allow an enabled observer to fetch a disabled-first cached query', (done) => {
    let calls = 0;
    const queryFn = async () => ({ calls: ++calls });
    const disabledQuery = spQuery({
      queryKey: ['disabled-first'],
      queryFn,
      enabled: false,
    });
    const enabledQuery = spQuery({
      queryKey: ['disabled-first'],
      queryFn,
      enabled: true,
    });

    setTimeout(() => {
      expect(calls).toBe(1);
      expect(enabledQuery.data()).toEqual({ calls: 1 });
      disabledQuery.destroy();
      enabledQuery.destroy();
      done();
    }, 10);
  });

  it('should handle enabled option (signal)', (done) => {
    const enabledSignal = signal(false);
    let query!: ReturnType<typeof spQuery<{ data: string }>>;
    TestBed.runInInjectionContext(() => {
      query = spQuery({
        queryKey: ['signal-enabled'],
        queryFn: async () => ({ data: 'fetched' }),
        enabled: enabledSignal,
      });
      TestBed.flushEffects();
    });
    setTimeout(() => {
      expect(query.data()).toBeUndefined();
      expect(query.isIdle()).toBe(true);
      enabledSignal.set(true);
      TestBed.flushEffects();
      setTimeout(() => {
        expect(query.data()).toEqual({ data: 'fetched' });
        expect(query.isSuccess()).toBe(true);
        done();
      }, 50);
    }, 50);
  });

  it('should handle initial data', (done) => {
    const initialData = { value: 'initial' };
    const query = spQuery({
      queryKey: ['initial'],
      queryFn: async () => ({ value: 'fetched' }),
      initialData,
    });
    expect(query.data()).toEqual(initialData);
    expect(query.isLoading()).toBe(false);
    setTimeout(() => {
      expect(query.data()).toEqual({ value: 'fetched' });
      expect(query.isSuccess()).toBe(true);
      done();
    }, 50);
  });

  it('should handle retry logic', (done) => {
    let attempts = 0;
    const query = spQuery({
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
    });
    setTimeout(() => {
      expect(query.data()).toEqual({ success: true });
      expect(query.isSuccess()).toBe(true);
      expect(attempts).toBe(3);
      done();
    }, 200);
  });

  it('should create query with createQuery helper', (done) => {
    const testData = { helper: true };
    const query = createQuery(['helper'], async () => testData, {
      staleTime: 5000,
    });
    expect(query).toBeDefined();
    setTimeout(() => {
      expect(query.data()).toEqual(testData);
      expect(query.isSuccess()).toBe(true);
      done();
    }, 50);
  });

  it('should handle stale time', (done) => {
    let callCount = 0;
    const query = spQuery({
      queryKey: ['stale'],
      queryFn: async () => {
        callCount++;
        return { count: callCount };
      },
      staleTime: 100,
    });
    setTimeout(async () => {
      expect(query.data()).toEqual({ count: 1 });
      expect(query.isStale()).toBe(false);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(query.isStale()).toBe(true);
      await query.refetch();
      expect(query.data()).toEqual({ count: 2 });
      done();
    }, 50);
  });

  it('should handle multiple queries with different keys', (done) => {
    const query1 = spQuery({
      queryKey: ['query1'],
      queryFn: async () => ({ id: 1 }),
    });
    const query2 = spQuery({
      queryKey: ['query2'],
      queryFn: async () => ({ id: 2 }),
    });
    setTimeout(() => {
      expect(query1.data()).toEqual({ id: 1 });
      expect(query2.data()).toEqual({ id: 2 });
      expect(query1.data()).not.toEqual(query2.data());
      done();
    }, 50);
  });

  it('should refetch on window focus when enabled', (done) => {
    let calls = 0;
    const query = spQuery({
      queryKey: ['focus-refetch'],
      queryFn: async () => {
        calls++;
        return { count: calls };
      },
      refetchOnWindowFocus: true,
    });
    setTimeout(() => {
      expect(query.data()).toEqual({ count: 1 });
      window.dispatchEvent(new Event('focus'));
      setTimeout(() => {
        expect(query.data()).toEqual({ count: 2 });
        done();
      }, 50);
    }, 50);
  });

  it('should refetch on interval when visible', (done) => {
    let calls = 0;
    spQuery({
      queryKey: ['interval-refetch'],
      queryFn: async () => {
        calls++;
        return { count: calls };
      },
      refetchInterval: 20,
      refetchIntervalInBackground: false,
    });
    setTimeout(() => {
      setTimeout(() => {
        expect(calls).toBeGreaterThanOrEqual(2);
        done();
      }, 60);
    }, 50);
  });

  it('should refetch on reconnect (online event) when enabled', (done) => {
    let calls = 0;
    const query = spQuery({
      queryKey: ['reconnect-refetch'],
      queryFn: async () => {
        calls++;
        return { count: calls };
      },
      refetchOnReconnect: true,
    });
    setTimeout(() => {
      expect(query.data()).toEqual({ count: 1 });
      window.dispatchEvent(new Event('online'));
      setTimeout(() => {
        expect(query.data()).toEqual({ count: 2 });
        done();
      }, 50);
    }, 50);
  });

  it('should refetch on interval in background when allowed', (done) => {
    let calls = 0;
    spQuery({
      queryKey: ['interval-background'],
      queryFn: async () => {
        calls++;
        return { count: calls };
      },
      refetchInterval: 20,
      refetchIntervalInBackground: true,
    });
    setTimeout(() => {
      setTimeout(() => {
        expect(calls).toBeGreaterThanOrEqual(2);
        done();
      }, 60);
    }, 50);
  });
  it('should support dependent queries with signal dependencies', (done) => {
    const userId = signal<number | null>(null);
    let query!: ReturnType<typeof createDependentQuery<{ id: number | null }>>;
    TestBed.runInInjectionContext(() => {
      query = createDependentQuery(
        ['dependent-user'],
        async () => ({ id: userId() }),
        [userId],
      );
      TestBed.flushEffects();
    });

    setTimeout(() => {
      expect(query.data()).toBeUndefined();
      userId.set(10);
      TestBed.flushEffects();

      setTimeout(() => {
        expect(query.data()).toEqual({ id: 10 });
        done();
      }, 50);
    }, 50);
  });
});
