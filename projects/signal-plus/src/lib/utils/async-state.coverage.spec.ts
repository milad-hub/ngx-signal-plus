import { fakeAsync, flushMicrotasks, tick } from '@angular/core/testing';
import { spAsync } from './async-state';

describe('spAsync gap behavior', () => {
  it('should swallow autoFetch failures without unhandled rejections', fakeAsync(() => {
    const state = spAsync<number>({
      initialValue: null,
      fetcher: () => Promise.reject(new Error('boom')),
      autoFetch: true,
    });

    tick(0);
    flushMicrotasks();

    expect(state.error()?.message).toBe('boom');
    expect(state.loading()).toBe(false);
  }));

  it('should retry with the default delay when retryDelay is not set', fakeAsync(() => {
    let calls = 0;
    const state = spAsync<number>({
      initialValue: null,
      fetcher: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error('x'))
          : Promise.resolve(7);
      },
      retryCount: 1,
    });

    state.refetch();
    flushMicrotasks();
    tick(1000);
    flushMicrotasks();

    expect(calls).toBe(2);
    expect(state.data()).toBe(7);
  }));

  it('should ignore a fetch that resolves after reset', fakeAsync(() => {
    let resolve!: (value: number) => void;
    const onSuccess = jasmine.createSpy('onSuccess');
    const state = spAsync<number>({
      initialValue: null,
      fetcher: () => new Promise((complete) => (resolve = complete)),
      onSuccess,
    });

    state.refetch();
    state.reset();
    resolve(1);
    flushMicrotasks();

    expect(state.data()).toBeNull();
    expect(state.loading()).toBe(false);
    expect(onSuccess).not.toHaveBeenCalled();
  }));

  it('should stop retries after reset', fakeAsync(() => {
    let calls = 0;
    const onError = jasmine.createSpy('onError');
    const state = spAsync<number>({
      initialValue: null,
      fetcher: () => {
        calls += 1;
        return Promise.reject(new Error('failed'));
      },
      retryCount: 1,
      retryDelay: 10,
      onError,
    });

    state.refetch().catch(() => undefined);
    flushMicrotasks();
    state.reset();
    tick(10);
    flushMicrotasks();

    expect(calls).toBe(1);
    expect(state.error()).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  }));

  it('should update state from an invalidated fetch without caching it', fakeAsync(() => {
    let resolve!: (value: number) => void;
    let calls = 0;
    const state = spAsync<number>({
      initialValue: null,
      cacheTime: 1000,
      fetcher: () => {
        calls += 1;
        return new Promise((complete) => (resolve = complete));
      },
    });

    state.refetch();
    state.invalidate();
    resolve(1);
    flushMicrotasks();
    state.refetch();
    flushMicrotasks();

    expect(state.data()).toBe(1);
    expect(calls).toBe(2);
  }));

  it('should start a new request when refetched after invalidate', fakeAsync(() => {
    const resolvers: ((value: string) => void)[] = [];
    const state = spAsync<string>({
      initialValue: null,
      cacheTime: 1000,
      fetcher: () => new Promise((resolve) => resolvers.push(resolve)),
    });

    state.refetch();
    state.invalidate();
    let latest: string | undefined;
    state.refetch().then((value) => (latest = value));
    resolvers[1]('new');
    flushMicrotasks();
    resolvers[0]('old');
    flushMicrotasks();

    expect(latest).toBe('new');
    expect(state.data()).toBe('new');
    expect(state.loading()).toBe(false);
  }));

  it('should not retry a request whose onSuccess throws', fakeAsync(() => {
    spyOn(console, 'error');
    let calls = 0;
    const state = spAsync<number>({
      initialValue: null,
      retryCount: 2,
      fetcher: () => Promise.resolve(++calls),
      onSuccess: () => {
        throw new Error('toast failed');
      },
    });

    state.refetch();
    tick(5000);

    expect(calls).toBe(1);
    expect(state.data()).toBe(1);
    expect(state.error()).toBeNull();
    expect(console.error).toHaveBeenCalledTimes(1);
  }));

  it('should stay loading while a retry is waiting', fakeAsync(() => {
    let calls = 0;
    const state = spAsync<number>({
      initialValue: null,
      retryCount: 1,
      retryDelay: 100,
      fetcher: () =>
        ++calls === 1 ? Promise.reject(new Error('x')) : Promise.resolve(2),
    });

    state.refetch();
    tick(50);
    expect(state.loading()).toBe(true);
    tick(50);
    expect(state.loading()).toBe(false);
    expect(state.data()).toBe(2);
  }));
});
