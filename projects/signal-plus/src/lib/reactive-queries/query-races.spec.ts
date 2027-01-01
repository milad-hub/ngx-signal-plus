import { signal } from '@angular/core';
import {
  TestBed,
  discardPeriodicTasks,
  fakeAsync,
  flushMicrotasks,
  tick,
} from '@angular/core/testing';
import { QueryClient } from './query-client';
import { setGlobalQueryClient } from './global-query-client';
import { spInfiniteQuery } from './sp-infinite-query';
import { spMutation } from './sp-mutation';
import { createDependentQuery, spQuery } from './sp-query';

interface Gate<T> {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

function createGates<T>() {
  const gates: Gate<T>[] = [];
  const request = () =>
    new Promise<T>((resolve, reject) => gates.push({ resolve, reject }));
  return { gates, request };
}

describe('query and mutation ordering', () => {
  let client: QueryClient;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    client = new QueryClient();
    setGlobalQueryClient(client);
  });

  afterEach(() => {
    client._dispose();
    setGlobalQueryClient(new QueryClient());
  });

  const append = (old: unknown, value: string) => [
    ...((old as string[] | undefined) ?? []),
    value,
  ];

  describe('callbacks', () => {
    beforeEach(() => spyOn(console, 'error'));

    const fail = () => {
      throw new Error('toast failed');
    };

    it('sends a mutation once when onSuccess throws', fakeAsync(() => {
      client.setQueryData(['list'], ['a']);
      let posts = 0;
      const onSettled = jasmine.createSpy('onSettled').and.callFake(fail);
      const onError = jasmine.createSpy('onError');
      const mutation = spMutation<string, string>({
        mutationFn: async (value) => {
          posts++;
          return value;
        },
        retry: 2,
        onSuccess: fail,
        onError,
        onSettled,
        optimisticUpdate: { queryKey: ['list'], updater: append },
      });

      let result: string | undefined;
      mutation.mutate('b').then((value) => (result = value));
      tick(1000);

      expect(posts).toBe(1);
      expect(result).toBe('b');
      expect(mutation.isSuccess()).toBe(true);
      expect(client.getQueryData(['list'])).toEqual(['a', 'b'] as never);
      expect(onError).not.toHaveBeenCalled();
      expect(onSettled).toHaveBeenCalledTimes(1);
      expect(console.error).toHaveBeenCalledTimes(2);
    }));

    it('rejects with the request error when onError throws', fakeAsync(() => {
      const mutation = spMutation<string, void>({
        mutationFn: () => Promise.reject(new Error('500')),
        onError: fail,
      });
      let message = '';
      mutation.mutate().catch((error: Error) => (message = error.message));
      flushMicrotasks();
      expect(message).toBe('500');
      expect(mutation.error()?.message).toBe('500');
    }));

    it('keeps query data when onSuccess throws, and updates the cache first', fakeAsync(() => {
      let gets = 0;
      let seen: unknown;
      const query = spQuery({
        queryKey: ['callback'],
        queryFn: async () => ++gets,
        retry: 2,
        onSuccess: () => {
          seen = client.getQueryData(['callback']);
          fail();
        },
      });
      tick(1000);
      expect(gets).toBe(1);
      expect(seen).toBe(1);
      expect(query.data()).toBe(1);
      expect(query.isSuccess()).toBe(true);
    }));

    it('does not call back for a cancelled query', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const onSuccess = jasmine.createSpy('onSuccess');
      spQuery({ queryKey: ['cancelled'], queryFn: request, onSuccess });
      client.cancelQueries(['cancelled']);
      gates[0].resolve('late');
      flushMicrotasks();
      expect(onSuccess).not.toHaveBeenCalled();
      expect(client.getQueryData(['cancelled'])).toBeUndefined();
    }));

    it('does not loop when onSuccess invalidates its own query', fakeAsync(() => {
      let gets = 0;
      const query = spQuery({
        queryKey: ['self'],
        queryFn: async () => ++gets,
        onSuccess: () => {
          client.invalidateQueries(['self']);
          client.refetchQueries(['self']);
        },
      });
      flushMicrotasks();
      expect(gets).toBe(1);
      expect(query.isFetching()).toBe(false);
    }));

    it('keeps a value written from onSuccess', fakeAsync(() => {
      const query = spQuery({
        queryKey: ['transformed'],
        queryFn: async () => 1,
        onSuccess: (data) => client.setQueryData(['transformed'], data + 1),
      });
      flushMicrotasks();
      expect(query.data()).toBe(2);
      expect(query.isSuccess()).toBe(true);
    }));
  });

  describe('overlapping mutations', () => {
    it('sends every different input and reports the latest', fakeAsync(() => {
      const gates: Record<string, Gate<string>> = {};
      const mutation = spMutation<string, string>({
        mutationFn: (id) =>
          new Promise((resolve, reject) => (gates[id] = { resolve, reject })),
      });
      const results: string[] = [];
      mutation.mutate('a').then((value) => results.push(value));
      mutation.mutate('b').then((value) => results.push(value));

      gates['b'].resolve('B');
      flushMicrotasks();
      gates['a'].resolve('A');
      flushMicrotasks();

      expect(results).toEqual(['B', 'A']);
      expect(mutation.data()).toBe('B');
      expect(mutation.variables()).toBe('b');
      expect(mutation.isLoading()).toBe(false);
    }));

    it('shares one request between equal inputs in a row', fakeAsync(() => {
      const sent: unknown[] = [];
      const mutation = spMutation<void, unknown>({
        mutationFn: async (value) => {
          sent.push(value);
          await new Promise((resolve) => setTimeout(resolve, 10));
        },
      });
      const first = mutation.mutate({ id: 1, tags: ['x'] });
      expect(mutation.mutate({ id: 1, tags: ['x'] })).toBe(first);
      mutation.mutate({ id: 1, tags: ['y'] });
      mutation.mutate({ id: 1, tags: ['x'] });
      mutation.mutate(new File(['a'], 'a.txt'));
      mutation.mutate(new File(['b'], 'b.txt'));
      tick(10);
      expect(sent.length).toBe(5);
    }));

    it('ignores a result that arrives after reset', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const mutation = spMutation<string, void>({ mutationFn: request });
      mutation.mutate();
      mutation.reset();
      gates[0].resolve('late');
      flushMicrotasks();
      expect(mutation.isIdle()).toBe(true);
      expect(mutation.data()).toBeUndefined();
    }));

    it('replaces earlier data and variables with empty ones', fakeAsync(() => {
      let result: string | undefined = 'one';
      const mutation = spMutation<string | undefined, string | null>({
        mutationFn: async () => result,
      });
      mutation.mutate('a');
      flushMicrotasks();
      result = undefined;
      mutation.mutate(null);
      flushMicrotasks();
      expect(mutation.data()).toBeUndefined();
      expect(mutation.variables()).toBeNull();
    }));
  });

  describe('mutation setup', () => {
    [
      { name: 'onMutate rejects', isUpdaterBroken: false },
      { name: 'the updater throws', isUpdaterBroken: true },
    ].forEach(({ name, isUpdaterBroken }) => {
      it(`settles and restores the cache when ${name}`, fakeAsync(() => {
        client.setQueryData(['list'], ['a']);
        const mutationFn = jasmine.createSpy('mutationFn');
        const onError = jasmine.createSpy('onError');
        const mutation = spMutation<string, string>({
          mutationFn,
          onMutate: () => Promise.reject(new Error('cannot start')),
          onError,
          optimisticUpdate: {
            queryKey: ['list'],
            updater: (old, value) => {
              if (isUpdaterBroken) {
                throw new Error('cannot update');
              }
              return append(old, value);
            },
          },
        });
        mutation.mutate('b').catch(() => undefined);
        flushMicrotasks();

        expect(mutationFn).not.toHaveBeenCalled();
        expect(mutation.isLoading()).toBe(false);
        expect(mutation.isError()).toBe(true);
        expect(onError).toHaveBeenCalledTimes(1);
        expect(client.getQueryData(['list'])).toEqual(['a'] as never);
      }));
    });
  });

  describe('optimistic updates', () => {
    const createAppend = (request: () => Promise<string>) =>
      spMutation<string, string>({
        mutationFn: request,
        optimisticUpdate: { queryKey: ['list'], updater: append },
      });

    it('undoes only the failed one of two', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      client.setQueryData(['list'], ['a']);
      const mutation = createAppend(request);
      mutation.mutate('b').catch(() => undefined);
      mutation.mutate('c').catch(() => undefined);
      expect(client.getQueryData(['list'])).toEqual(['a', 'b', 'c'] as never);

      gates[0].reject(new Error('500'));
      flushMicrotasks();
      expect(client.getQueryData(['list'])).toEqual(['a', 'c'] as never);

      gates[1].reject(new Error('500'));
      flushMicrotasks();
      expect(client.getQueryData(['list'])).toEqual(['a'] as never);
    }));

    it('keeps an accepted one when an earlier one fails later', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      client.setQueryData(['list'], ['a']);
      const mutation = createAppend(request);
      mutation.mutate('b').catch(() => undefined);
      mutation.mutate('c');
      gates[1].resolve('c');
      flushMicrotasks();
      gates[0].reject(new Error('500'));
      flushMicrotasks();
      expect(client.getQueryData(['list'])).toEqual(['a', 'c'] as never);
    }));

    it('keeps direct writes made while it was pending', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      client.setQueryData(['list'], ['a']);
      const mutation = createAppend(request);
      mutation.mutate('b').catch(() => undefined);
      client.setQueryData<string[]>(['list'], (old) => append(old, 'pushed'));
      gates[0].reject(new Error('500'));
      flushMicrotasks();
      expect(client.getQueryData(['list'])).toEqual(['a', 'pushed'] as never);

      mutation.mutate('b').catch(() => undefined);
      client.setQueryData(['list'], ['replaced']);
      gates[1].reject(new Error('500'));
      flushMicrotasks();
      expect(client.getQueryData(['list'])).toEqual(['replaced'] as never);
    }));

    it('leaves an uncached key empty after a failure', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      createAppend(request)
        .mutate('b')
        .catch(() => undefined);
      gates[0].reject(new Error('500'));
      flushMicrotasks();
      const state = client.getQueryState(['list']);
      expect(state?.data).toBeUndefined();
      expect(state?.isSuccess).toBe(false);
      expect(state?.isIdle).toBe(true);
    }));

    it('ignores an older fetch and loads again when it settles', fakeAsync(() => {
      const gets = createGates<string[]>();
      const posts = createGates<string>();
      const query = spQuery({ queryKey: ['list'], queryFn: gets.request });
      createAppend(posts.request).mutate('new');

      gets.gates[0].resolve(['old']);
      flushMicrotasks();
      expect(query.data()).toEqual(['new']);

      posts.gates[0].resolve('new');
      flushMicrotasks();
      expect(gets.gates.length).toBe(2);
      gets.gates[1].resolve(['old', 'new']);
      flushMicrotasks();
      expect(query.data()).toEqual(['old', 'new']);
    }));

    it('loads again when a fetch landed while it was pending', fakeAsync(() => {
      const gets = createGates<string[]>();
      const posts = createGates<string>();
      client.setQueryData(['list'], ['old']);
      const query = spQuery({
        queryKey: ['list'],
        queryFn: gets.request,
        enabled: true,
        staleTime: 60000,
      });
      createAppend(posts.request).mutate('new');
      query.refetch();
      gets.gates[0].resolve(['old']);
      flushMicrotasks();
      posts.gates[0].resolve('new');
      flushMicrotasks();
      expect(gets.gates.length).toBe(2);
      gets.gates[1].resolve(['old', 'new']);
      flushMicrotasks();
      expect(query.data()).toEqual(['old', 'new']);
      query.destroy();
    }));

    it('keeps a pending one while another fails and refetches', fakeAsync(() => {
      const gets = createGates<string[]>();
      const posts = createGates<string>();
      client.setQueryData(['list'], ['a']);
      const query = spQuery({
        queryKey: ['list'],
        queryFn: gets.request,
        staleTime: 60000,
      });
      const mutation = spMutation<string, string>({
        mutationFn: posts.request,
        optimisticUpdate: {
          queryKey: ['list'],
          updater: append,
          invalidateOnSettled: true,
        },
      });
      mutation.mutate('b').catch(() => undefined);
      mutation.mutate('c');
      posts.gates[0].reject(new Error('500'));
      flushMicrotasks();
      gets.gates.forEach((gate) => gate.resolve(['a']));
      flushMicrotasks();
      expect(query.data()).toEqual(['a', 'c']);

      const before = gets.gates.length;
      posts.gates[1].resolve('c');
      flushMicrotasks();
      expect(gets.gates.length).toBe(before + 1);
      gets.gates[before].resolve(['a', 'c']);
      flushMicrotasks();
      expect(query.data()).toEqual(['a', 'c']);
      expect(query.isFetching()).toBe(false);
      query.destroy();
    }));

    it('ignores a fetch still running when the last one settles', fakeAsync(() => {
      const gets = createGates<string[]>();
      const posts = createGates<string>();
      const query = spQuery({
        queryKey: ['list'],
        queryFn: gets.request,
        staleTime: 60000,
      });
      gets.gates[0].resolve(['a']);
      flushMicrotasks();
      createAppend(posts.request).mutate('b');
      query.refetch();
      posts.gates[0].resolve('b');
      flushMicrotasks();
      gets.gates[1].resolve(['a']);
      flushMicrotasks();
      expect(query.data()).toEqual(['a', 'b']);
      gets.gates[2].resolve(['a', 'b']);
      flushMicrotasks();
      expect(query.data()).toEqual(['a', 'b']);
      expect(query.isStale()).toBe(false);
    }));

    it('refetches once when onSuccess already invalidated', fakeAsync(() => {
      let gets = 0;
      spQuery({ queryKey: ['list'], queryFn: async () => [`${++gets}`] });
      flushMicrotasks();
      const mutation = spMutation<string, string>({
        mutationFn: async (value) => value,
        onSuccess: () => client.invalidateQueries(['list']),
        optimisticUpdate: {
          queryKey: ['list'],
          updater: append,
          invalidateOnSettled: true,
        },
      });
      mutation.mutate('b');
      flushMicrotasks();
      expect(gets).toBe(2);
    }));
  });

  describe('status flags', () => {
    const flagsOf = (key: string[]) => {
      const state = client.getQueryState(key)!;
      return (['isIdle', 'isLoading', 'isSuccess', 'isError'] as const).filter(
        (flag) => state[flag],
      );
    };

    it('is idle after a first load is cancelled', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const query = spQuery({ queryKey: ['flags'], queryFn: request });
      expect(flagsOf(['flags'])).toEqual(['isLoading']);
      client.cancelQueries(['flags']);
      expect(flagsOf(['flags'])).toEqual(['isIdle']);
      expect(query.isIdle()).toBe(true);

      query.refetch();
      expect(flagsOf(['flags'])).toEqual(['isLoading']);
      gates[1].resolve('data');
      flushMicrotasks();
      expect(flagsOf(['flags'])).toEqual(['isSuccess']);
    }));

    it('is idle after a request with an outdated key is dropped', fakeAsync(() => {
      const id = signal('1');
      const { request } = createGates<string>();
      const query = spQuery({ queryKey: ['flags', id], queryFn: request });
      query.destroy();
      id.set('2');
      client.refetchQueries(['flags', '1']).catch(() => undefined);
      flushMicrotasks();
      expect(flagsOf(['flags', '1'])).toEqual(['isIdle']);
    }));

    [true, false].forEach((hasData) => {
      it(`sets one flag when refetching after an error ${hasData ? 'with' : 'without'} data`, fakeAsync(() => {
        const { gates, request } = createGates<string>();
        const query = spQuery({ queryKey: ['flags'], queryFn: request });
        if (hasData) {
          gates[0].resolve('data');
          flushMicrotasks();
          query.refetch().catch(() => undefined);
        }
        gates[gates.length - 1].reject(new Error('500'));
        flushMicrotasks();
        expect(flagsOf(['flags'])).toEqual(['isError']);

        query.refetch();
        expect(flagsOf(['flags'])).toEqual([
          hasData ? 'isSuccess' : 'isLoading',
        ]);
        client.cancelQueries(['flags']);
        expect(flagsOf(['flags'])).toEqual([hasData ? 'isSuccess' : 'isIdle']);
      }));
    });
  });

  describe('writes and invalidation during a fetch', () => {
    it('keeps a value written after the fetch started', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const query = spQuery({ queryKey: ['value'], queryFn: request });
      client.setQueryData(['value'], 'newer');
      gates[0].resolve('older');
      flushMicrotasks();
      expect(query.data()).toBe('newer');
      expect(query.isFetching()).toBe(false);
      expect(client.getQueryState(['value'])?.isStale).toBe(true);
    }));

    it('reloads when a partial write replaced the first fetch', fakeAsync(() => {
      const { gates, request } = createGates<string[]>();
      const query = spQuery({ queryKey: ['feed'], queryFn: request });
      client.setQueryData<string[]>(['feed'], (old) => append(old, 'pushed'));
      gates[0].resolve(['a']);
      flushMicrotasks();
      expect(query.data()).toEqual(['pushed']);
      gates[1].resolve(['a', 'pushed']);
      flushMicrotasks();
      expect(query.data()).toEqual(['a', 'pushed']);
    }));

    it('still polls after a write replaced the first fetch', fakeAsync(() => {
      let gets = 0;
      const query = spQuery<number>({
        queryKey: ['poll'],
        queryFn: async () => ++gets,
        refetchInterval: 100,
        refetchIntervalInBackground: true,
      });
      client.setQueryData(['poll'], 50);
      tick(100);
      expect(query.data()).toBe(gets);
      query.destroy();
      discardPeriodicTasks();
    }));

    it('refetches once after an invalidated fetch lands', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const query = spQuery({
        queryKey: ['value'],
        queryFn: request,
        staleTime: 60000,
      });
      client.invalidateQueries(['value']);
      client.invalidateQueries(['value']);
      let refetched: string | undefined;
      query.refetch().then((value) => (refetched = value));
      gates[0].resolve('before');
      flushMicrotasks();
      expect(gates.length).toBe(2);
      expect(refetched).toBeUndefined();
      gates[1].resolve('after');
      flushMicrotasks();
      expect(gates.length).toBe(2);
      expect(refetched).toBe('after');
      expect(query.data()).toBe('after');
      expect(query.isStale()).toBe(false);
      query.destroy();
    }));

    it('refetches after an invalidated fetch fails', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const query = spQuery({ queryKey: ['value'], queryFn: request });
      client.invalidateQueries(['value']);
      gates[0].reject(new Error('500'));
      flushMicrotasks();
      gates[1].resolve('after');
      flushMicrotasks();
      expect(query.data()).toBe('after');
      expect(query.isSuccess()).toBe(true);
    }));

    it('marks the data stale when nobody is watching', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      client.fetchQuery(['value'], {
        queryKey: ['value'],
        queryFn: request,
        staleTime: 60000,
      });
      client.invalidateQueries(['value']);
      gates[0].resolve('before');
      flushMicrotasks();
      expect(gates.length).toBe(1);
      expect(client.getQueryState(['value'])?.isStale).toBe(true);
    }));
  });

  describe('seeded keys', () => {
    it('uses the fetcher of the first query that has one', fakeAsync(() => {
      client.setQueryData(['seed'], 'seed');
      const query = spQuery({
        queryKey: ['seed'],
        queryFn: async () => 'server',
      });
      expect(query.data()).toBe('seed');
      flushMicrotasks();
      expect(query.data()).toBe('server');
    }));

    it('respects staleTime for a seeded value', fakeAsync(() => {
      const queryFn = jasmine.createSpy('queryFn').and.resolveTo('server');
      const options = { queryFn, staleTime: 1000 };
      client.setQueryData(['fresh'], 'seed');
      client.setQueryData(['marked'], 'seed', true);
      client.setQueryData(['partial'], () => 'seed');
      const queries = ['fresh', 'marked', 'partial'].map((key) =>
        spQuery({ queryKey: [key], ...options }),
      );
      flushMicrotasks();
      expect(queries.map((query) => query.data())).toEqual([
        'seed',
        'server',
        'server',
      ]);
      tick(1000);
      expect(queries[0].isStale()).toBe(true);
      queries.forEach((query) => query.destroy());
    }));

    it('keeps the value when refetched without a fetcher', fakeAsync(() => {
      client.setQueryData<number>(['seed'], (old) => (old ?? 0) + 1);
      client.refetchQueries(['seed']);
      client.invalidateQueries(['seed']);
      flushMicrotasks();
      expect(client.getQueryData(['seed'])).toBe(1 as never);
    }));

    it('fetches through fetchQuery', fakeAsync(() => {
      client.setQueryData(['seed'], 'seed');
      client.fetchQuery(['seed'], {
        queryKey: ['seed'],
        queryFn: async () => 'server',
      });
      flushMicrotasks();
      expect(client.getQueryData(['seed'])).toBe('server' as never);
    }));
  });

  describe('signals in keys and dependencies', () => {
    const flush = () => {
      TestBed.flushEffects();
      flushMicrotasks();
    };

    it('follows a signal in the key', fakeAsync(() => {
      const id = signal<string | null>('1');
      const query = TestBed.runInInjectionContext(() =>
        createDependentQuery(['profile', id], async () => `user-${id()}`, [id]),
      );
      flush();
      expect(query.data()).toBe('user-1');

      id.set('2');
      TestBed.flushEffects();
      expect(query.data()).toBeUndefined();
      expect(query.isLoading()).toBe(true);
      flushMicrotasks();
      expect(query.data()).toBe('user-2');
      expect(client.getQueryData(['profile', '1'])).toBe('user-1' as never);

      id.set(null);
      TestBed.flushEffects();
      expect(query.data()).toBeUndefined();
      query.destroy();
    }));

    it('drops data of the previous dependency under a fixed key', fakeAsync(() => {
      const id = signal('1');
      const query = TestBed.runInInjectionContext(() =>
        createDependentQuery(['profile'], async () => `user-${id()}`, [id], {
          staleTime: 60000,
        }),
      );
      flush();
      id.set('2');
      TestBed.flushEffects();
      expect(query.data()).toBeUndefined();
      flushMicrotasks();
      expect(query.data()).toBe('user-2');
      query.destroy();

      const other = TestBed.runInInjectionContext(() =>
        createDependentQuery(['profile'], async () => 'user-3', [signal('3')]),
      );
      expect(other.data()).toBeUndefined();
      flushMicrotasks();
      expect(other.data()).toBe('user-3');
      other.destroy();
    }));

    it('never stores a retry of the previous key under that key', fakeAsync(() => {
      const id = signal('1');
      const asked: string[] = [];
      const query = TestBed.runInInjectionContext(() =>
        spQuery({
          queryKey: ['profile', id],
          queryFn: async () => {
            asked.push(id());
            if (asked.length === 1) {
              throw new Error('500');
            }
            return `user-${id()}`;
          },
          retry: 1,
          retryDelay: 100,
        }),
      );
      flush();
      id.set('2');
      flush();
      tick(100);
      expect(asked).toEqual(['1', '2']);
      expect(query.data()).toBe('user-2');
      expect(client.getQueryData(['profile', '1'])).toBeUndefined();

      id.set('1');
      flush();
      expect(query.data()).toBe('user-1');
      query.destroy();
    }));

    [true, false].forEach((hasFixedKey) => {
      const name = hasFixedKey ? 'a fixed key' : 'a signal key';

      it(`stores nothing from a destroyed query with ${name} once its signal changed`, fakeAsync(() => {
        const id = signal('1');
        const { gates, request } = createGates<void>();
        const query = TestBed.runInInjectionContext(() =>
          createDependentQuery(
            hasFixedKey ? ['profile'] : ['profile', id],
            async () => {
              await request();
              return `user-${id()}`;
            },
            [id],
            { retry: 1, retryDelay: 100 },
          ),
        );
        flush();
        gates[0].reject(new Error('500'));
        flushMicrotasks();
        query.destroy();
        id.set('2');
        tick(100);
        gates[1]?.resolve();
        flushMicrotasks();
        const key = hasFixedKey ? ['profile'] : ['profile', '1'];
        expect(client.getQueryData(key)).toBeUndefined();
        expect(client.getQueryState(key)?.isFetching).toBe(false);
      }));

      it(`uses initialData with ${name} only for the first value`, fakeAsync(() => {
        const id = signal<string | null>(null);
        const query = TestBed.runInInjectionContext(() =>
          createDependentQuery(
            hasFixedKey ? ['profile'] : ['profile', id],
            async () => `user-${id()}`,
            [id],
            { initialData: 'seed-1' },
          ),
        );
        const expectEmpty = () => {
          expect(query.data()).toBeUndefined();
          expect(query.isSuccess()).toBe(false);
        };
        TestBed.flushEffects();
        expectEmpty();
        expect(query.isIdle()).toBe(true);
        expect(
          client.getQueryData(hasFixedKey ? ['profile'] : ['profile', null!]),
        ).toBeUndefined();

        id.set('1');
        TestBed.flushEffects();
        expect(query.data()).toBe('seed-1');
        flushMicrotasks();
        expect(query.data()).toBe('user-1');

        id.set(null);
        flush();
        expectEmpty();
        expect(query.isIdle()).toBe(true);

        id.set('2');
        TestBed.flushEffects();
        expectEmpty();
        expect(query.isLoading()).toBe(true);
        flushMicrotasks();
        expect(query.data()).toBe('user-2');
        query.destroy();
      }));

      it(`stops loading with ${name} when a destroyed query is refetched`, fakeAsync(() => {
        const id = signal('1');
        const { gates, request } = createGates<string>();
        const query = TestBed.runInInjectionContext(() =>
          createDependentQuery(
            hasFixedKey ? ['profile'] : ['profile', id],
            request,
            [id],
          ),
        );
        flush();
        query.destroy();
        id.set('2');
        const key = hasFixedKey ? ['profile'] : ['profile', '1'];
        client.refetchQueries(key).catch(() => undefined);
        gates[0].resolve('user-1');
        flushMicrotasks();
        expect(client.getQueryState(key)?.isFetching).toBe(false);
        expect(client.getQueryState(key)?.isLoading).toBe(false);
        expect(client.isFetching()).toBe(false);
      }));

      it(`shows nothing with ${name} while the dependency is missing`, fakeAsync(() => {
        const id = signal<string | null>('1');
        const query = TestBed.runInInjectionContext(() =>
          createDependentQuery(
            hasFixedKey ? ['profile'] : ['profile', id],
            async () => `user-${id()}`,
            [id],
            { staleTime: 60000 },
          ),
        );
        flush();
        expect(query.data()).toBe('user-1');

        id.set(null);
        flush();
        expect(query.data()).toBeUndefined();
        expect(query.isSuccess()).toBe(false);
        expect(query.isIdle()).toBe(true);

        id.set('2');
        TestBed.flushEffects();
        expect(query.data()).toBeUndefined();
        flushMicrotasks();
        expect(query.data()).toBe('user-2');

        id.set(null);
        flush();
        id.set('2');
        flush();
        expect(query.data()).toBe('user-2');
        query.destroy();
      }));
    });

    it('still caches a destroyed query whose signal did not change', fakeAsync(() => {
      const id = signal('1');
      const { gates, request } = createGates<string>();
      const query = TestBed.runInInjectionContext(() =>
        spQuery({ queryKey: ['profile', id], queryFn: request }),
      );
      flush();
      query.destroy();
      gates[0].resolve('user-1');
      flushMicrotasks();
      expect(client.getQueryData(['profile', '1'])).toBe('user-1' as never);
    }));

    it('moves to the new key when polling outside an injection context', fakeAsync(() => {
      const id = signal('1');
      const query = spQuery({
        queryKey: ['profile', id],
        queryFn: async () => `user-${id()}`,
        refetchInterval: 100,
        refetchIntervalInBackground: true,
      });
      flushMicrotasks();
      id.set('2');
      tick(100);
      expect(query.data()).toBe('user-2');
      expect(client.getQueryData(['profile', '1'])).toBe('user-1' as never);
      query.destroy();
      discardPeriodicTasks();
    }));

    it('hands a shared entry to the remaining query', fakeAsync(() => {
      const moving = signal('1');
      const create = (id: () => string) =>
        TestBed.runInInjectionContext(() =>
          spQuery({
            queryKey: ['profile', id],
            queryFn: async () => `user-${id()}`,
          }),
        );
      const first = create(moving);
      const second = create(signal('1'));
      flush();
      moving.set('2');
      flush();
      client.invalidateQueries(['profile', '1']);
      flush();
      expect(first.data()).toBe('user-2');
      expect(second.data()).toBe('user-1');
      first.destroy();
      second.destroy();
    }));

    it('separates infinite queries keyed by a signal', fakeAsync(() => {
      const create = (id: string) =>
        spInfiniteQuery<string, number>({
          queryKey: ['feed', signal(id)],
          queryFn: async (page) => `${id}-${page}`,
          initialPageParam: 1,
          getNextPageParam: () => undefined,
        });
      const first = create('a');
      flushMicrotasks();
      const second = create('b');
      flushMicrotasks();
      expect(first.pages()).toEqual(['a-1']);
      expect(second.pages()).toEqual(['b-1']);
    }));
  });

  describe('enabled as a signal', () => {
    const create = (
      enabled: ReturnType<typeof signal<boolean>>,
      queryFn: () => Promise<string>,
    ) =>
      TestBed.runInInjectionContext(() =>
        spQuery({ queryKey: ['gated'], queryFn, enabled }),
      );

    it('finishes loading when disabled during a fetch', fakeAsync(() => {
      const { gates, request } = createGates<string>();
      const enabled = signal(true);
      const query = create(enabled, request);
      TestBed.flushEffects();
      enabled.set(false);
      TestBed.flushEffects();
      gates[0].resolve('data');
      flushMicrotasks();
      expect(query.isLoading()).toBe(false);
      expect(query.isFetching()).toBe(false);
      expect(query.data()).toBe('data');
    }));

    it('shows the result of refetch while disabled', fakeAsync(() => {
      const query = create(signal(false), async () => 'data');
      TestBed.flushEffects();
      query.refetch();
      flushMicrotasks();
      expect(query.data()).toBe('data');
    }));

    it('does not refetch on invalidation while disabled', fakeAsync(() => {
      const enabled = signal(true);
      let gets = 0;
      create(enabled, async () => `${++gets}`);
      TestBed.flushEffects();
      flushMicrotasks();
      enabled.set(false);
      TestBed.flushEffects();
      client.invalidateQueries(['gated']);
      flushMicrotasks();
      expect(gets).toBe(1);
      enabled.set(true);
      TestBed.flushEffects();
      flushMicrotasks();
      expect(gets).toBe(2);
    }));

    it('joins the cached entry again after it was removed', fakeAsync(() => {
      const enabled = signal(true);
      let gets = 0;
      const query = create(enabled, async () => `${++gets}`);
      TestBed.flushEffects();
      flushMicrotasks();
      enabled.set(false);
      TestBed.flushEffects();
      client.getQueryCache().delete(['gated']);
      enabled.set(true);
      TestBed.flushEffects();
      flushMicrotasks();
      client.invalidateQueries(['gated']);
      flushMicrotasks();
      expect(gets).toBe(3);
      expect(query.data()).toBe('3');
    }));
  });
});
