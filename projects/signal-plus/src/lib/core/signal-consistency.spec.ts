import {
  Component,
  computed,
  createEnvironmentInjector,
  EnvironmentInjector,
  Injectable,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { MiddlewareContext } from '../models/middleware.model';
import { SignalPlus } from '../models/signal-plus.model';
import { spInfiniteQuery } from '../reactive-queries/sp-infinite-query';
import { Query } from '../reactive-queries/query-cache';
import { spQuery } from '../reactive-queries/sp-query';
import { sp } from '../utils/create';
import { spDebug } from '../utils/debug';
import { enhance } from '../utils/enhance';
import { spClearMiddleware, spUseMiddleware } from '../utils/middleware';
import { _setServerModeForTesting } from '../utils/platform';
import {
  spBatch,
  spIsTransactionActive,
  spTransaction,
  TransactionError,
} from '../utils/transactions';
import { _resolveScope, provideSignalPlus } from './scope';

@Injectable({ providedIn: 'root' })
class TaskRegistry {
  pending = 0;
  started = 0;
  lowest = 0;

  add(): () => void {
    this.pending++;
    this.started++;
    return () => {
      this.pending--;
      this.lowest = Math.min(this.lowest, this.pending);
    };
  }
}

interface PromiseWithReply {
  promise: Promise<string>;
  resolve: (value: string) => void;
  reject: (error: Error) => void;
}

const createReply = (): PromiseWithReply => {
  const reply = {} as PromiseWithReply;
  reply.promise = new Promise<string>((resolve, reject) => {
    reply.resolve = resolve;
    reply.reject = reject;
  });
  return reply;
};

const createScope = (
  options?: Parameters<typeof provideSignalPlus>[0],
): EnvironmentInjector =>
  createEnvironmentInjector(
    [provideSignalPlus(options)],
    TestBed.inject(EnvironmentInjector),
  );

describe('signal consistency', () => {
  afterEach(() => {
    _setServerModeForTesting(false);
    spClearMiddleware();
    spDebug.clear();
    localStorage.clear();
  });

  describe('writable source', () => {
    it('records a direct source write when distinctUntilChanged is on', () => {
      const source = signal(1);
      const seen: number[] = [];
      const contexts: MiddlewareContext<unknown>[] = [];
      spUseMiddleware({ name: 'record', onSet: (ctx) => contexts.push(ctx) });
      const enhanced = TestBed.runInInjectionContext(() =>
        enhance(source)
          .distinct()
          .withHistory()
          .persist('source-distinct')
          .build(),
      );
      enhanced.subscribe((value) => seen.push(value));
      TestBed.flushEffects();

      source.set(2);
      TestBed.flushEffects();

      expect(enhanced.history()).toEqual([1, 2]);
      expect(seen).toEqual([1, 2]);
      expect(localStorage.getItem('source-distinct')).toBe('2');
      expect(enhanced.previousValue).toBe(1);
      expect(
        contexts.map(({ oldValue, newValue }) => [oldValue, newValue]),
      ).toEqual([[1, 2]]);

      enhanced.undo();
      expect(source()).toBe(1);
    });
  });

  describe('source that starts undefined', () => {
    it('records the first value when distinct() is on', () => {
      const source = signal<string | undefined>(undefined);
      const seen: (string | undefined)[] = [];
      const enhanced = TestBed.runInInjectionContext(() =>
        enhance(source).distinct().withHistory().build(),
      );
      enhanced.subscribe((value) => seen.push(value));
      TestBed.flushEffects();

      source.set('ready');
      TestBed.flushEffects();

      expect(seen).toEqual([undefined, 'ready']);
      expect(enhanced.history()).toEqual([undefined, 'ready']);
      expect(enhanced.previousValue).toBeUndefined();
    });
  });

  describe('read-only source', () => {
    it('reads every member from the live source', () => {
      const base = signal(1);
      const enhanced = enhance(computed(() => base() * 10))
        .validate((value) => value < 50 || 'too big')
        .build();
      const seen: number[] = [];

      base.set(10);
      enhanced.subscribe((value) => seen.push(value));

      expect(enhanced.value).toBe(100);
      expect(enhanced.errors()).toEqual(['too big']);
      expect(enhanced.isValid()).toBe(false);
      expect(enhanced.validate()).toBe(false);
      expect(enhanced.isDirty()).toBe(true);
      expect(seen).toEqual([100]);
    });

    it('follows the source in history, storage and subscribers', () => {
      const base = signal(1);
      const enhanced = TestBed.runInInjectionContext(() =>
        enhance(computed(() => base() * 10))
          .withHistory()
          .persist('read-only-source')
          .build(),
      );
      const seen: number[] = [];
      enhanced.subscribe((value) => seen.push(value));
      TestBed.flushEffects();

      base.set(2);
      TestBed.flushEffects();

      expect(seen).toEqual([10, 20]);
      expect(enhanced.history()).toEqual([10, 20]);
      expect(localStorage.getItem('read-only-source')).toBe('20');
    });

    it('does not let a stored value replace the live one', () => {
      localStorage.setItem('read-only-stored', '999');
      const enhanced = enhance(computed(() => 5))
        .withHistory()
        .persist('read-only-stored')
        .build();

      expect(enhanced.value).toBe(5);
      expect(enhanced.initialValue).toBe(5);
      expect(enhanced.history()).toEqual([5]);
      expect(enhanced.isDirty()).toBe(false);
    });
  });

  describe('async validation', () => {
    it('ignores the result of a superseded run', fakeAsync(() => {
      const name = sp('')
        .validateAsync(
          (value) =>
            new Promise<boolean>((resolve) =>
              setTimeout(
                () => resolve(value !== 'taken'),
                value === 'taken' ? 500 : 10,
              ),
            ),
        )
        .build();

      name.setValue('taken');
      tick(60);
      name.setValue('free');
      tick(70);
      expect(name.isValidating()).toBe(false);

      tick(1000);
      expect(name.asyncErrors()).toEqual([]);
    }));

    it('ignores a run that finishes after destroy', fakeAsync(() => {
      const name = sp('')
        .validateAsync(
          () =>
            new Promise<boolean>((resolve) =>
              setTimeout(() => resolve(false), 100),
            ),
        )
        .build();

      name.setValue('a');
      tick(60);
      name.destroy();
      tick(200);

      expect(name.asyncErrors()).toEqual([]);
    }));
  });

  describe('delivery order', () => {
    it('leaves every subscriber on the newest value after a nested write', () => {
      const count = sp(0).build();
      const later: number[] = [];
      count.subscribe((value) => {
        if (value === 1) {
          count.setValue(2);
        }
      });
      count.subscribe((value) => later.push(value));

      count.setValue(1);

      expect(later).toEqual([0, 2]);
    });

    it('drops a queued value when a module batch meets a scoped signal', () => {
      const injector = createScope();
      const { first, second } = runInInjectionContext(injector, () => ({
        first: sp(0).build(),
        second: sp(0).build(),
      }));
      const seen: number[] = [];
      second.subscribe((value) => seen.push(value));
      first.subscribe((value) => {
        if (value === 1) {
          second.setValue(2);
        }
      });

      spBatch(() => {
        first.setValue(1);
        second.setValue(1);
      });

      expect(second.value).toBe(2);
      expect(seen).toEqual([0, 2]);
      injector.destroy();
    });
  });

  describe('transactions', () => {
    const failAfterWriting = (...signals: SignalPlus<number>[]): unknown => {
      try {
        spTransaction(() => {
          signals.forEach((item) => item.setValue(5));
          throw new Error('stop');
        });
      } catch (error) {
        return error;
      }
      return undefined;
    };

    it('restores every signal when a subscriber opens a transaction', () => {
      const first = sp(0).build();
      const second = sp(0).build();
      const log = sp(0).build();
      const seenTogether: number[][] = [];
      first.subscribe((value) => {
        if (value === 0) {
          seenTogether.push([first.value, second.value]);
          spTransaction(() => log.setValue(log.value + 1));
        }
      });

      const error = failAfterWriting(first, second);

      expect(first.value).toBe(0);
      expect(second.value).toBe(0);
      expect(log.value).toBe(2);
      expect(seenTogether).toEqual([
        [0, 0],
        [0, 0],
      ]);
      expect((error as TransactionError).rollbackSuccessful).toBe(true);
      expect(spIsTransactionActive()).toBe(false);
    });

    it('rejects an async callback and rolls its writes back', async () => {
      const count = sp(0).build();
      const unhandled = jasmine.createSpy('unhandledrejection');
      window.addEventListener('unhandledrejection', unhandled);

      expect(() =>
        spTransaction(async () => {
          count.setValue(1);
          await Promise.resolve();
          throw new Error('late');
        }),
      ).toThrowError(TransactionError, /does not support async callbacks/);
      expect(count.value).toBe(0);
      expect(spIsTransactionActive()).toBe(false);

      await new Promise((resolve) => setTimeout(resolve));
      window.removeEventListener('unhandledrejection', unhandled);
      expect(unhandled).not.toHaveBeenCalled();
    });
  });

  describe('native async callback', () => {
    it('is refused before it can write', async () => {
      const count = sp(0).persist('native-async').build();
      const callback = new Function(
        'count',
        'return async () => { count.setValue(1); await null; count.setValue(2); }',
      )(count) as () => Promise<void>;

      expect(() => spTransaction(callback)).toThrowError(
        TransactionError,
        /does not support async callbacks/,
      );
      await new Promise((resolve) => setTimeout(resolve));

      expect(count.value).toBe(0);
      expect(localStorage.getItem('native-async')).toBeNull();
      expect(spIsTransactionActive()).toBe(false);
    });
  });

  describe('automatic cleanup', () => {
    it('releases storage listeners with the component that owns them', () => {
      @Component({ standalone: true, template: '' })
      class Host {
        readonly first = sp(0).persist('owned-first').build();
        readonly second = sp(0).persist('owned-second').build();
      }
      const add = spyOn(window, 'addEventListener').and.callThrough();
      const remove = spyOn(window, 'removeEventListener').and.callThrough();
      const countStorage = (spy: jasmine.Spy): number =>
        spy.calls.allArgs().filter(([type]) => type === 'storage').length;

      for (let i = 0; i < 3; i++) {
        const fixture = TestBed.createComponent(Host);
        fixture.componentInstance.first.setValue(i);
        fixture.destroy();
      }

      expect(countStorage(add)).toBe(6);
      expect(countStorage(remove)).toBe(6);
      expect(localStorage.getItem('owned-first')).toBe('2');
    });

    it('still saves debounced input when its component is destroyed', fakeAsync(() => {
      @Component({ standalone: true, template: '' })
      class Host {
        readonly draft = sp('').debounce(100).persist('owned-draft').build();
      }
      const fixture = TestBed.createComponent(Host);
      fixture.componentInstance.draft.setValue('typed');

      fixture.destroy();
      tick(100);

      expect(localStorage.getItem('owned-draft')).toBe('"typed"');
    }));
  });

  describe('provided scope', () => {
    it('keeps debug values of one server request out of another', () => {
      _setServerModeForTesting(true);
      const requestA = createScope();
      const requestB = createScope();
      const session = runInInjectionContext(requestA, () =>
        sp('secret').debug('session').build(),
      );
      session.setValue('token');

      expect(
        runInInjectionContext(requestA, () => spDebug.exportState())[0]
          .lastValue,
      ).toBe('token');
      expect(
        runInInjectionContext(requestB, () => spDebug.exportState()),
      ).toEqual([]);
      expect(spDebug.exportState()).toEqual([]);

      requestA.destroy();
      requestB.destroy();
    });

    it('shows debug values outside an injector in the browser', () => {
      const injector = createScope();
      runInInjectionContext(injector, () => sp(1).debug('visible').build());

      expect(spDebug.getActiveSignals()).toEqual(['visible']);
      injector.destroy();
    });

    it('runs module middleware once, and lets a scoped one replace it', () => {
      const calls: string[] = [];
      spUseMiddleware({ name: 'shared', onSet: () => calls.push('shared') });
      spUseMiddleware({
        name: 'replaced',
        onSet: () => calls.push('module'),
        onError: () => calls.push('module error'),
      });
      const injector = createScope();
      const count = runInInjectionContext(injector, () => {
        spUseMiddleware({
          name: 'replaced',
          onSet: () => calls.push('scoped'),
        });
        return sp(0).build();
      });

      count.setValue(1);
      expect(calls).toEqual(['shared', 'scoped']);

      sp(0).build().setValue(1);
      expect(calls).toEqual(['shared', 'scoped', 'shared', 'module']);
      injector.destroy();
    });
  });

  describe('pending tasks', () => {
    const wait = (ms: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, ms));
    const settle = (): Promise<void> => wait(0);

    it('holds server rendering until the query settles', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      let respond: (value: string) => void = () => undefined;
      const result = runInInjectionContext(injector, () =>
        spQuery({
          queryKey: ['pending-task'],
          queryFn: () =>
            new Promise<string>((resolve) => {
              respond = resolve;
            }),
        }),
      );
      TestBed.flushEffects();
      await settle();
      expect(tasks.pending).toBe(1);

      respond('data');
      await settle();

      expect(result.data()).toBe('data');
      expect(tasks.pending).toBe(0);
      injector.destroy();
    });

    it('releases after a failed query and when the request is destroyed', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      runInInjectionContext(injector, () => {
        spQuery({
          queryKey: ['pending-failed'],
          queryFn: () => Promise.reject(new Error('down')),
          retry: 0,
        });
        spQuery({
          queryKey: ['pending-forever'],
          queryFn: () => new Promise<string>(() => undefined),
        });
      });
      TestBed.flushEffects();
      await settle();
      expect(tasks.started).toBe(2);
      expect(tasks.pending).toBe(1);

      injector.destroy();
      expect(tasks.pending).toBe(0);
    });

    it('holds server rendering for the first page of an infinite query', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      const result = runInInjectionContext(injector, () =>
        spInfiniteQuery<string, number>({
          queryKey: ['pending-pages'],
          initialPageParam: 0,
          queryFn: () => Promise.resolve('page'),
          getNextPageParam: () => undefined,
        }),
      );
      TestBed.flushEffects();
      await settle();
      await settle();

      expect(tasks.started).toBe(1);
      expect(tasks.pending).toBe(0);
      expect(result.pages()).toEqual(['page']);
      injector.destroy();
    });

    it('stops waiting for queries that were destroyed', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      const never = (): Promise<string> => new Promise(() => undefined);
      const watch = () =>
        runInInjectionContext(injector, () =>
          spQuery({ queryKey: ['pending-left'], queryFn: never }),
        );
      const pages = runInInjectionContext(injector, () =>
        spInfiniteQuery<string, number>({
          queryKey: ['pending-left-pages'],
          initialPageParam: 0,
          queryFn: never,
          getNextPageParam: () => undefined,
        }),
      );
      const first = watch();
      const second = watch();
      TestBed.flushEffects();
      await settle();
      expect(tasks.pending).toBe(2);

      pages.destroy();
      expect(tasks.pending).toBe(1);
      first.destroy();
      expect(tasks.pending).toBe(1);
      second.destroy();
      expect(tasks.pending).toBe(0);

      const third = watch();
      TestBed.flushEffects();
      await settle();
      expect(tasks.pending).toBe(1);
      third.destroy();
      expect(tasks.pending).toBe(0);
      injector.destroy();
    });

    it('keeps waiting for fetchQuery after the last query is destroyed', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      const client = _resolveScope(injector).queryClient;
      const replies: PromiseWithReply[] = [];
      const options = {
        queryKey: ['pending-shared'],
        queryFn: () => {
          const reply = createReply();
          replies.push(reply);
          return reply.promise;
        },
        retry: 1,
        retryDelay: 0,
      };
      const watched = runInInjectionContext(injector, () => spQuery(options));
      TestBed.flushEffects();
      await settle();
      const fetched = client.fetchQuery(['pending-shared'], options);

      watched.destroy();
      expect(tasks.pending).toBe(1);
      replies[0].reject(new Error('down'));
      await settle();
      await settle();
      expect(replies.length).toBe(2);
      expect(tasks.pending).toBe(1);

      replies[1].resolve('loaded');
      expect(await fetched).toBe('loaded');
      await settle();
      expect(tasks.pending).toBe(0);
      expect(tasks.lowest).toBe(0);
      injector.destroy();
    });

    it('never drops to zero between an outdated request and its follow-up', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      const client = _resolveScope(injector).queryClient;
      const replies: PromiseWithReply[] = [];
      const options = {
        queryKey: ['pending-outdated'],
        queryFn: () => {
          const reply = createReply();
          replies.push(reply);
          return reply.promise;
        },
      };
      void client.fetchQuery(['pending-outdated'], options);
      await settle();
      client.invalidateQueries(['pending-outdated']);
      const fresh = client.fetchQuery(['pending-outdated'], options);

      const startedBefore = tasks.started;
      replies[0].resolve('old');
      await settle();
      await settle();
      expect(replies.length).toBe(2);
      expect(tasks.pending).toBe(1);
      expect(tasks.started).toBe(startedBefore);

      replies[1].resolve('new');
      expect(await fresh).toBe('new');
      await settle();
      expect(tasks.pending).toBe(0);
      injector.destroy();
    });

    it('releases a cancelled fetchQuery and a late page exactly once', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      const client = _resolveScope(injector).queryClient;
      const reply = createReply();
      const pages = runInInjectionContext(injector, () =>
        spInfiniteQuery<string, number>({
          queryKey: ['pending-late-page'],
          initialPageParam: 0,
          queryFn: () => reply.promise,
          getNextPageParam: () => undefined,
        }),
      );
      client
        .fetchQuery(['pending-cancelled'], {
          queryKey: ['pending-cancelled'],
          queryFn: () => reply.promise,
        })
        .catch(() => undefined);
      await settle();
      expect(tasks.pending).toBe(2);

      client.getQueryCache().get(['pending-cancelled'])?.cancel();
      pages.destroy();
      expect(tasks.pending).toBe(0);

      reply.resolve('late');
      await settle();
      expect(tasks.pending).toBe(0);
      expect(tasks.lowest).toBe(0);
      injector.destroy();
    });

    it('keeps an expired entry until its callers finish', async () => {
      for (const isServer of [true, false]) {
        _setServerModeForTesting(isServer);
        const tasks = TestBed.inject(TaskRegistry);
        const injector = createScope({ pendingTasks: TaskRegistry });
        const client = _resolveScope(injector).queryClient;
        const reply = createReply();
        const key = ['pending-expired', String(isServer)];
        const options = {
          queryKey: key,
          queryFn: () => reply.promise,
          cacheTime: 0,
        };
        const watched = runInInjectionContext(injector, () => spQuery(options));
        TestBed.flushEffects();
        await settle();
        const fetched = client.fetchQuery(key, options);
        watched.destroy();
        await wait(20);
        expect(client.getQueryCache().get(key)).toBeDefined();
        expect(tasks.pending).toBe(isServer ? 1 : 0);

        reply.resolve('loaded');
        expect(await fetched).toBe('loaded');
        await wait(20);
        expect(client.getQueryCache().get(key)).toBeUndefined();
        expect(tasks.pending).toBe(0);
        injector.destroy();
      }
    });

    it('releases callers of removed, cancelled and replaced entries', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      const client = _resolveScope(injector).queryClient;
      const cache = client.getQueryCache();
      const start = (key: string): void => {
        client
          .fetchQuery([key], {
            queryKey: [key],
            queryFn: () => new Promise<string>(() => undefined),
          })
          .catch(() => undefined);
      };
      start('removed');
      start('cancelled');
      start('replaced');
      await settle();
      expect(tasks.pending).toBe(3);

      cache.delete(['removed']);
      expect(tasks.pending).toBe(2);
      cache.get(['cancelled'])?.cancel();
      expect(tasks.pending).toBe(1);
      cache.set(
        ['replaced'],
        new Query<string>(['replaced'], { queryKey: ['replaced'] }),
      );
      injector.destroy();
      expect(tasks.pending).toBe(0);
      expect(tasks.lowest).toBe(0);
    });

    it('marks a call it ended itself as handled, and no other failure', async () => {
      const stateKey = Zone.__symbol__('state');
      const handledAfter = async (
        ending: string,
        isServer: boolean,
      ): Promise<boolean> => {
        _setServerModeForTesting(isServer);
        const injector = createScope({ pendingTasks: TaskRegistry });
        const client = _resolveScope(injector).queryClient;
        const key = ['handled', ending, String(isServer)];
        const failed = client.fetchQuery(key, {
          queryKey: key,
          queryFn: () => Promise.reject(new Error('down')),
          retry: ending === 'failure' ? 0 : 1,
          retryDelay: 1000,
        });
        await wait(5);
        if (ending === 'delete') {
          client.getQueryCache().delete(key);
        } else if (ending === 'cancel') {
          client.cancelQueries(key);
        }
        injector.destroy();
        await wait(5);
        const state = (failed as unknown as Record<string, unknown>)[stateKey];
        await expectAsync(failed).toBeRejected();
        return state === false;
      };

      for (const isServer of [true, false]) {
        expect(await handledAfter('delete', isServer)).toBe(true);
        expect(await handledAfter('cancel', isServer)).toBe(true);
        expect(await handledAfter('teardown', isServer)).toBe(true);
        expect(await handledAfter('failure', isServer)).toBe(false);
      }
      expect(TestBed.inject(TaskRegistry).pending).toBe(0);
    });

    it('lets a queryFn end its own request while it starts', async () => {
      for (const isServer of [true, false]) {
        for (const ending of ['cancel', 'delete', 'teardown']) {
          _setServerModeForTesting(isServer);
          const tasks = TestBed.inject(TaskRegistry);
          const injector = createScope({ pendingTasks: TaskRegistry });
          const client = _resolveScope(injector).queryClient;
          const key = ['self-ended', ending, String(isServer)];
          const failed = client.fetchQuery(key, {
            queryKey: key,
            queryFn: () => {
              if (ending === 'cancel') {
                client.cancelQueries(key);
              } else if (ending === 'delete') {
                client.getQueryCache().delete(key);
              } else {
                injector.destroy();
              }
              return Promise.reject(new Error('down'));
            },
            retry: 0,
          });
          await wait(5);

          const state = (failed as unknown as Record<string, unknown>)[
            Zone.__symbol__('state')
          ];
          expect(state).toBe(false);
          await expectAsync(failed).toBeRejectedWithError('down');
          expect(tasks.pending).toBe(0);
          if (ending !== 'teardown') {
            injector.destroy();
          }
        }
      }
    });

    it('keeps newer data when a queryFn cancels itself as it starts', async () => {
      for (const fails of [true, false]) {
        const injector = createScope();
        const client = _resolveScope(injector).queryClient;
        const key = ['self-cancelled', String(fails)];
        const onSuccess = jasmine.createSpy('onSuccess');
        const onError = jasmine.createSpy('onError');
        const queryFn = jasmine.createSpy('queryFn').and.callFake(() => {
          client.cancelQueries(key);
          client.setQueryData(key, 'new');
          return fails
            ? Promise.reject(new Error('down'))
            : Promise.resolve('old');
        });
        const call = client.fetchQuery(key, {
          queryKey: key,
          queryFn,
          retry: 2,
          retryDelay: 0,
          onSuccess,
          onError,
        });
        await call.catch(() => undefined);
        await wait(10);

        const state = client.getQueryState(key);
        expect(state?.data).toBe('new');
        expect(state?.isFetching).toBe(false);
        expect(state?.isError).toBe(false);
        expect(queryFn).toHaveBeenCalledTimes(1);
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
        injector.destroy();
      }
    });

    it('does not start a request that an observer cancels first', async () => {
      const queryFn = jasmine.createSpy('queryFn').and.resolveTo('old');
      const query = new Query<string>(['observer-cancels'], {
        queryKey: ['observer-cancels'],
        queryFn,
      });
      const stop = query.subscribe({
        options: {
          queryKey: ['observer-cancels'],
          queryFn,
          enabled: false,
        },
        onStateUpdate: (state) => {
          if (state.isFetching) {
            query.cancel();
          }
        },
      });

      await expectAsync(query.fetch()).toBeRejectedWithError('Query aborted');
      expect(queryFn).not.toHaveBeenCalled();
      expect(query.getState().isFetching).toBe(false);
      stop();
      query.destroy();
    });

    it('completes a request whose observer throws', async () => {
      _setServerModeForTesting(true);
      const logged = spyOn(console, 'error');
      const tasks = TestBed.inject(TaskRegistry);

      for (const isSeeded of [false, true]) {
        for (const throwsOn of ['start', 'end']) {
          const injector = createScope({ pendingTasks: TaskRegistry });
          const client = _resolveScope(injector).queryClient;
          const key = ['throwing-observer', String(isSeeded), throwsOn];
          const options = {
            queryKey: key,
            queryFn: jasmine.createSpy('queryFn').and.resolveTo('loaded'),
            enabled: false,
          };
          const query = new Query<string>(key, options);
          client.getQueryCache().set(key, query);
          if (isSeeded) {
            client.setQueryData(key, 'seed');
          }
          const seen: (string | undefined)[] = [];
          let isArmed = false;
          const stopThrowing = query.subscribe({
            options,
            onStateUpdate: (state) => {
              if (isArmed && state.isFetching === (throwsOn === 'start')) {
                throw new Error('observer');
              }
            },
          });
          const stopWatching = query.subscribe({
            options,
            onStateUpdate: (state) => seen.push(state.data),
          });
          isArmed = true;
          logged.calls.reset();

          expect(await client.fetchQuery<string>(key, options)).toBe('loaded');
          await wait(5);

          expect(logged).toHaveBeenCalled();
          expect(seen[seen.length - 1]).toBe('loaded');
          expect(query.getState().isSuccess).toBe(true);
          expect(query.getState().isFetching).toBe(false);
          expect(options.queryFn).toHaveBeenCalledTimes(1);
          expect(tasks.pending).toBe(0);

          expect(await query.refetch()).toBe('loaded');
          expect(options.queryFn).toHaveBeenCalledTimes(2);
          stopThrowing();
          stopWatching();
          injector.destroy();
        }
      }
    });

    it('shares the request when a queryFn asks for its own key', async () => {
      const injector = createScope();
      const client = _resolveScope(injector).queryClient;
      const key = ['self-joined'];
      let inner: Promise<string> | undefined;
      const options = {
        queryKey: key,
        queryFn: jasmine.createSpy('queryFn').and.callFake(() => {
          inner = client.fetchQuery<string>(key, options);
          return Promise.resolve('data');
        }),
      };

      expect(await client.fetchQuery<string>(key, options)).toBe('data');
      expect(await inner).toBe('data');
      expect(options.queryFn).toHaveBeenCalledTimes(1);
      injector.destroy();
    });

    it('holds rendering until the caller has used the result', async () => {
      _setServerModeForTesting(true);
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      const client = _resolveScope(injector).queryClient;
      const load = async (): Promise<string> =>
        await client.fetchQuery(['pending-used'], {
          queryKey: ['pending-used'],
          queryFn: () => Promise.resolve('data'),
        });
      let pendingWhenUsed = 0;
      await load().then(() => (pendingWhenUsed = tasks.pending));

      expect(pendingWhenUsed).toBe(1);
      await wait(5);
      expect(tasks.pending).toBe(0);
      injector.destroy();
    });

    it('adds no task in the browser', async () => {
      const tasks = TestBed.inject(TaskRegistry);
      const injector = createScope({ pendingTasks: TaskRegistry });
      runInInjectionContext(injector, () =>
        spQuery({
          queryKey: ['pending-browser'],
          queryFn: () => Promise.resolve('data'),
        }),
      );
      TestBed.flushEffects();
      await settle();

      expect(tasks.started).toBe(0);
      injector.destroy();
    });
  });
});
