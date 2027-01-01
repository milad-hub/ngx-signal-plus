import {
  EnvironmentInjector,
  createEnvironmentInjector,
  runInInjectionContext,
} from '@angular/core';
import {
  TestBed,
  fakeAsync,
  flush,
  flushMicrotasks,
} from '@angular/core/testing';
import { SignalPlus } from '../models';
import {
  getGlobalQueryClient,
  setGlobalQueryClient,
} from '../reactive-queries/global-query-client';
import { QueryClient } from '../reactive-queries/query-client';
import { spQuery } from '../reactive-queries/sp-query';
import { sp } from '../utils/create';
import {
  spClearMiddleware,
  spGetMiddlewareCount,
  spUseMiddleware,
} from '../utils/middleware';
import {
  _resetTransactionState,
  spBatch,
  spIsInBatch,
  spIsInTransaction,
  spIsTransactionActive,
  spTransaction,
} from '../utils/transactions';
import {
  SignalPlusScope,
  _getModuleScope,
  _resolveScope,
  provideSignalPlus,
} from './scope';

describe('injector-scoped library state', () => {
  let requestA: EnvironmentInjector;
  let requestB: EnvironmentInjector;

  // Two live injectors at once, which is what one Node process serving two
  // concurrent SSR requests actually looks like
  beforeEach(() => {
    TestBed.configureTestingModule({});
    const parent = TestBed.inject(EnvironmentInjector);
    requestA = createEnvironmentInjector([provideSignalPlus()], parent);
    requestB = createEnvironmentInjector([provideSignalPlus()], parent);
  });

  afterEach(() => {
    requestA.destroy();
    requestB.destroy();
    _resetTransactionState(_getModuleScope());
    _getModuleScope().middleware.length = 0;
  });

  it('gives each injector its own scope', () => {
    const scopeA = _resolveScope(requestA);
    const scopeB = _resolveScope(requestB);

    expect(scopeA).toBeInstanceOf(SignalPlusScope);
    expect(scopeB).toBeInstanceOf(SignalPlusScope);
    expect(scopeA).not.toBe(scopeB);
    expect(scopeA).not.toBe(_getModuleScope());
    expect(scopeB).not.toBe(_getModuleScope());
  });

  it('applies the provider default query options to the scope client', () => {
    const parent = TestBed.inject(EnvironmentInjector);
    const configured = createEnvironmentInjector(
      [provideSignalPlus({ defaultQueryOptions: { staleTime: 4321 } })],
      parent,
    );

    try {
      const client = runInInjectionContext(configured, () =>
        getGlobalQueryClient(),
      );

      expect(client.getDefaultOptions().staleTime).toBe(4321);
      expect(_resolveScope(requestA).queryClient.getDefaultOptions().staleTime)
        .withContext('an unconfigured scope keeps the built-in default')
        .toBe(0);
    } finally {
      configured.destroy();
    }
  });

  it('reports batch membership per scope with and without a signal', () => {
    const counter: SignalPlus<number> = runInInjectionContext(requestA, () =>
      sp(0).build(),
    );

    expect(spIsInBatch()).toBe(false);
    expect(spIsInBatch(counter)).toBe(false);

    runInInjectionContext(requestA, () =>
      spBatch(() => {
        expect(spIsInBatch()).toBe(true);
        expect(spIsInBatch(counter)).toBe(true);
        expect(runInInjectionContext(requestB, () => spIsInBatch())).toBe(
          false,
        );
      }),
    );

    expect(spIsInBatch()).toBe(false);
  });

  it('holds independent query caches per injector', () => {
    const clientA = runInInjectionContext(requestA, () =>
      getGlobalQueryClient(),
    );
    const clientB = runInInjectionContext(requestB, () =>
      getGlobalQueryClient(),
    );

    clientA.setQueryData(['scoped', 'user'], 'from-a');

    expect(clientA).not.toBe(clientB);
    expect(clientA.getQueryData(['scoped', 'user'])).toBe('from-a');
    expect(clientB.getQueryData(['scoped', 'user'])).toBeUndefined();
  });

  it('isolates middleware per injector', () => {
    runInInjectionContext(requestA, () => {
      spUseMiddleware({ name: 'scoped-a' });
      expect(spGetMiddlewareCount()).toBe(1);
    });

    expect(runInInjectionContext(requestB, () => spGetMiddlewareCount())).toBe(
      0,
    );
    expect(spGetMiddlewareCount()).toBe(0);
  });

  it('does not let one injector observe another injector transaction', () => {
    const scopeA = _resolveScope(requestA);
    const scopeB = _resolveScope(requestB);

    runInInjectionContext(requestA, () => {
      spTransaction(() => {
        expect(spIsTransactionActive()).toBe(true);
        expect(scopeA.transaction.active).toBe(true);
        expect(scopeB.transaction.active).toBe(false);
        expect(_getModuleScope().transaction.active).toBe(false);
      });
    });

    expect(scopeA.transaction.active).toBe(false);
    expect(runInInjectionContext(requestB, () => spIsTransactionActive())).toBe(
      false,
    );
  });

  it('runs concurrent transactions in two injectors without interference', () => {
    const counterA: SignalPlus<number> = runInInjectionContext(requestA, () =>
      sp(1).build(),
    );
    const counterB: SignalPlus<number> = runInInjectionContext(requestB, () =>
      sp(1).build(),
    );

    runInInjectionContext(requestA, () => {
      spTransaction(() => {
        counterA.setValue(5);
        expect(spIsInTransaction(counterA)).toBe(true);
        expect(spIsInTransaction(counterB)).toBe(false);
      });
    });

    expect(counterA.value).toBe(5);
    expect(counterB.value).toBe(1);
  });

  it('rolls back only the signals belonging to the failing injector', () => {
    const counterA: SignalPlus<number> = runInInjectionContext(requestA, () =>
      sp(1).build(),
    );
    const counterB: SignalPlus<number> = runInInjectionContext(requestB, () =>
      sp(1).build(),
    );

    expect(() =>
      runInInjectionContext(requestA, () =>
        spTransaction(() => {
          counterA.setValue(10);
          counterB.setValue(10);
          throw new Error('boom');
        }),
      ),
    ).toThrow();

    expect(counterA.value).toBe(1);
    expect(counterB.value).toBe(10);
  });

  describe('module fallback', () => {
    it('resolves the module scope outside any injection context', () => {
      expect(_resolveScope()).toBe(_getModuleScope());
    });

    it('resolves the module scope when no provider is present', () => {
      const bare = TestBed.inject(EnvironmentInjector);

      expect(_resolveScope(bare)).toBe(_getModuleScope());
      expect(runInInjectionContext(bare, () => _resolveScope())).toBe(
        _getModuleScope(),
      );
    });

    it('keeps middleware global when registered outside an injector', () => {
      spUseMiddleware({ name: 'fallback-only' });

      expect(spGetMiddlewareCount()).toBe(1);
      expect(_getModuleScope().middleware.length).toBe(1);

      spClearMiddleware();
      expect(spGetMiddlewareCount()).toBe(0);
    });

    it('keeps setGlobalQueryClient pointed at the module scope', () => {
      const original = getGlobalQueryClient();
      const replacement = new QueryClient();
      setGlobalQueryClient(replacement);

      expect(getGlobalQueryClient()).toBe(replacement);
      expect(_getModuleScope().queryClient).toBe(replacement);

      setGlobalQueryClient(original);
    });

    it('tracks a fallback transaction against a signal built in an injector', () => {
      const counter: SignalPlus<number> = runInInjectionContext(requestA, () =>
        sp(0).build(),
      );

      spTransaction(() => {
        counter.setValue(7);
        expect(spIsInTransaction(counter)).toBe(true);
      });

      expect(counter.value).toBe(7);
    });
  });

  describe('teardown', () => {
    const createScope = () =>
      createEnvironmentInjector(
        [provideSignalPlus()],
        TestBed.inject(EnvironmentInjector),
      );

    const createQuery = (
      scope: EnvironmentInjector,
      queryFn: () => Promise<string>,
    ) =>
      runInInjectionContext(scope, () =>
        spQuery({
          queryKey: ['teardown'],
          queryFn,
          staleTime: 5000,
          refetchInterval: 1000,
          refetchIntervalInBackground: true,
        }),
      );

    it('leaves no timer behind when the injector is destroyed', fakeAsync(() => {
      const scope = createScope();
      const query = createQuery(scope, async () => 'value');
      flushMicrotasks();
      expect(query.data()).toBe('value');

      scope.destroy();
      expect(flush()).toBe(0);
    }));

    it('schedules nothing when a fetch finishes after teardown', fakeAsync(() => {
      const scope = createScope();
      createQuery(
        scope,
        () => new Promise((resolve) => setTimeout(() => resolve('late'), 100)),
      );

      scope.destroy();
      expect(flush()).toBe(100);
    }));

    it('cancels a pending retry', fakeAsync(() => {
      const scope = createScope();
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.callFake(() => Promise.reject(new Error('offline')));
      const onError = jasmine.createSpy('onError');
      runInInjectionContext(scope, () =>
        spQuery({
          queryKey: ['teardown'],
          queryFn,
          retry: 3,
          retryDelay: 800,
          onError,
        }),
      );
      flushMicrotasks();

      scope.destroy();
      expect(flush()).toBe(0);
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
    }));

    it('does not run callbacks or refill the cache after teardown', fakeAsync(() => {
      const scope = createScope();
      const client = scope.get(SignalPlusScope).queryClient;
      const onSuccess = jasmine
        .createSpy('onSuccess')
        .and.callFake((value: string) =>
          client.setQueryData(['teardown'], value),
        );
      const onSettled = jasmine.createSpy('onSettled');
      runInInjectionContext(scope, () =>
        spQuery({
          queryKey: ['teardown'],
          queryFn: () =>
            new Promise<string>((resolve) =>
              setTimeout(() => resolve('late'), 100),
            ),
          staleTime: 5000,
          onSuccess,
          onSettled,
        }),
      );

      scope.destroy();
      expect(flush()).toBe(100);
      expect(onSuccess).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
      expect(client.getStats().totalQueries).toBe(0);
    }));

    it('ignores cache writes and refetches after teardown', fakeAsync(() => {
      const scope = createScope();
      const client = scope.get(SignalPlusScope).queryClient;
      client.setDefaultOptions({ staleTime: 5000 });
      const queryFn = jasmine.createSpy('queryFn').and.resolveTo('value');
      const query = createQuery(scope, queryFn);
      flushMicrotasks();

      scope.destroy();
      client.setQueryData(['other'], 'late');
      query.refetch();

      expect(flush()).toBe(0);
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(client.getQueryData(['other'])).toBeUndefined();
    }));

    it('rejects a refetch after teardown when there is no data', async () => {
      const scope = createScope();
      const queryFn = jasmine
        .createSpy('queryFn')
        .and.returnValue(new Promise<string>(() => undefined));
      const query = createQuery(scope, queryFn);

      scope.destroy();
      await expectAsync(query.refetch()).toBeRejectedWithError(
        'Query was destroyed',
      );
      expect(queryFn).toHaveBeenCalledTimes(1);
    });

    it('resolves a refetch after teardown with the last data', async () => {
      const scope = createScope();
      const query = createQuery(scope, async () => 'value');
      await query.refetch();

      scope.destroy();
      await expectAsync(query.refetch()).toBeResolvedTo('value');
    });

    describe('ignored promises', () => {
      const wait = (ms: number) =>
        new Promise((resolve) => setTimeout(resolve, ms));
      const offline = () => Promise.reject(new Error('offline'));
      const options = (queryFn: () => Promise<string>) => ({
        queryKey: ['ignored'],
        queryFn,
        retry: 1,
        retryDelay: 60,
      });
      let onUnhandled: jasmine.Spy;

      beforeEach(() => {
        onUnhandled = jasmine
          .createSpy('onUnhandled')
          .and.callFake((event: Event) => event.preventDefault());
        window.addEventListener('unhandledrejection', onUnhandled);
      });

      afterEach(() =>
        window.removeEventListener('unhandledrejection', onUnhandled),
      );

      const calls: Record<string, (client: QueryClient) => Promise<unknown>> = {
        prefetchQuery: (client) =>
          client.prefetchQuery(['ignored'], options(offline)),
        fetchQuery: (client) =>
          client.fetchQuery(['ignored'], options(offline)),
        refetchQueries: (client) => client.refetchQueries(['ignored']),
      };

      Object.entries(calls).forEach(([name, call]) => {
        it(`${name} started after teardown raises nothing`, async () => {
          const scope = createScope();
          const client = scope.get(SignalPlusScope).queryClient;
          scope.destroy();
          call(client);
          await wait(20);
          expect(onUnhandled).not.toHaveBeenCalled();
        });

        it(`${name} waiting on a retry during teardown raises nothing`, async () => {
          const scope = createScope();
          const client = scope.get(SignalPlusScope).queryClient;
          runInInjectionContext(scope, () => spQuery(options(offline)));
          call(client);
          await wait(10);
          scope.destroy();
          await wait(20);
          expect(onUnhandled).not.toHaveBeenCalled();
        });
      });

      it('refetch raises nothing before or after teardown', async () => {
        const scope = createScope();
        const query = runInInjectionContext(scope, () =>
          spQuery(options(offline)),
        );
        query.refetch();
        await wait(10);
        scope.destroy();
        query.refetch();
        await wait(20);
        expect(onUnhandled).not.toHaveBeenCalled();
      });

      it('prefetchQuery still rejects while the client is live', async () => {
        const client = createScope().get(SignalPlusScope).queryClient;
        await expectAsync(
          client.prefetchQuery(['live'], {
            queryKey: ['live'],
            queryFn: offline,
          }),
        ).toBeRejectedWithError('offline');
      });
    });

    it('does not run updaters after teardown', () => {
      const scope = createScope();
      const client = scope.get(SignalPlusScope).queryClient;
      const updater = jasmine.createSpy('updater').and.returnValue('late');
      client.setQueryData(['known'], 'value');
      const known = client.getQueryCache().get<string>(['known']);

      scope.destroy();
      client.setQueryData(['known'], updater);
      client.setQueryData(['new'], updater);
      known?.setOptimisticData(updater);

      expect(updater).not.toHaveBeenCalled();
    });

    it('leaves a client it did not create running', () => {
      const scope = createScope();
      const shared = new QueryClient();
      const own = scope.get(SignalPlusScope).queryClient;
      const disposeShared = spyOn(shared, '_dispose');
      const disposeOwn = spyOn(own, '_dispose').and.callThrough();
      runInInjectionContext(scope, () => setGlobalQueryClient(shared));

      scope.destroy();
      expect(disposeShared).not.toHaveBeenCalled();
      expect(disposeOwn).toHaveBeenCalledTimes(1);
    });
  });
});
