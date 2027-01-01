import {
  createEnvironmentInjector,
  EnvironmentInjector,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { spCollection } from '../utils/collection';
import { sp } from '../utils/create';
import { spDebug } from '../utils/debug';
import { enhance } from '../utils/enhance';
import {
  spAnalyticsMiddleware,
  spClearMiddleware,
  spRemoveMiddleware,
  spUseMiddleware,
} from '../utils/middleware';
import { spMonitor } from '../utils/monitor';
import { _setServerModeForTesting } from '../utils/platform';
import { spGetModifiedSignals, spTransaction } from '../utils/transactions';
import { SignalBuilder } from './signal-builder';
import { SignalPlusService } from './signal-plus.service';

const receiveFromOtherTab = (key: string, newValue: string): void => {
  window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
};

const failTransaction = (write: () => void): void => {
  expect(() =>
    spTransaction(() => {
      write();
      throw new Error('stop');
    }),
  ).toThrowError('Transaction failed: stop');
};

describe('signal edge cases', () => {
  beforeEach(() => localStorage.clear());

  afterEach(() => {
    localStorage.clear();
    spClearMiddleware();
    spDebug.clear();
    spMonitor.clear();
  });

  describe('debounced writes', () => {
    it('applies them at once on the server', () => {
      _setServerModeForTesting(true);
      try {
        const count = sp(0).debounce(100).build();
        count.setValue(5);
        expect(count.value).toBe(5);
      } finally {
        _setServerModeForTesting(false);
      }
    });

    it('builds each update on the pending value', fakeAsync(() => {
      const count = sp(0).debounce(100).build();
      count.update((value) => value + 1);
      count.update((value) => value + 1);
      count.update((value) => value + 1);
      tick(100);
      expect(count.value).toBe(3);
    }));

    it('builds writable updates on the pending value', fakeAsync(() => {
      const count = sp(0).debounce(100).build();
      count.writable.update((value) => value + 1);
      count.writable.update((value) => value + 1);
      tick(100);
      expect(count.value).toBe(2);
    }));

    it('reports a rejected one to onError once and does not throw', fakeAsync(() => {
      const onError = jasmine.createSpy('onError');
      const count = sp(0)
        .validate((value) => value >= 0)
        .onError(onError)
        .debounce(100)
        .build();
      count.setValue(-1);
      expect(() => tick(100)).not.toThrow();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(count.value).toBe(0);
    }));

    it('is cancelled by undo at the first history entry', fakeAsync(() => {
      const count = sp(0).withHistory().debounce(100).build();
      count.setValue(1);
      count.undo();
      tick(100);
      expect(count.value).toBe(0);
    }));

    it('keeps a direct source write that lands before it', fakeAsync(() => {
      const source = signal(0);
      const count = TestBed.runInInjectionContext(() =>
        enhance(source).withHistory().debounce(100).build(),
      );
      count.setValue(2);
      source.set(1);
      TestBed.flushEffects();
      tick(100);
      expect(count.history()).toContain(1);
    }));
  });

  describe('equality', () => {
    it('tells two Sets apart', () => {
      const tags = sp(new Set(['a']))
        .distinct()
        .build();
      tags.setValue(new Set(['a', 'b']));
      expect(tags.value.size).toBe(2);
      expect(tags.isDirty()).toBe(true);
      expect(tags.hasChanged()).toBe(true);
    });

    it('respects a source that refuses the write', () => {
      const source = signal(
        { id: 1, text: 'old' },
        {
          equal: (a, b) => a.id === b.id,
        },
      );
      const item = enhance(source).withHistory().build();
      const seen: string[] = [];
      item.subscribe((value) => seen.push(value.text));
      item.setValue({ id: 1, text: 'new' });
      expect(item.history().length).toBe(1);
      expect(seen).not.toContain('new');
    });

    it('clears hasChanged after writing the same value again', () => {
      const count = sp(0).build();
      count.setValue(1);
      expect(count.hasChanged()).toBe(true);
      count.setValue(1);
      expect(count.hasChanged()).toBe(false);
    });
  });

  describe('copies', () => {
    it('keeps class instances and functions', () => {
      class Money {
        constructor(readonly amount: number) {}
        label(): string {
          return `$${this.amount}`;
        }
      }
      const price = sp({ money: new Money(5), format: (): string => 'x' })
        .withHistory()
        .build();
      price.setValue({ money: new Money(6), format: () => 'y' });
      price.undo();
      expect(price.value.money.label()).toBe('$5');
      expect(price.value.format()).toBe('x');
    });

    it('protects the initial value from edits in place', () => {
      const user = sp({ name: 'Ann' }).build();
      user.value.name = 'changed';
      expect(user.initialValue).toEqual({ name: 'Ann' });
      user.reset();
      user.value.name = 'changed again';
      user.reset();
      expect(user.value).toEqual({ name: 'Ann' });
    });

    it('does not change a built signal when its builder is reused', () => {
      const builder = new SignalBuilder(0);
      const first = builder.build();
      builder.validate((value) => value < 5).persist('reused');
      first.setValue(9);
      expect(first.value).toBe(9);
      expect(localStorage.getItem('reused')).toBeNull();
    });
  });

  describe('undo and reset', () => {
    it('updates previousValue', () => {
      const count = sp(1).withHistory().build();
      count.setValue(2);
      count.undo();
      expect(count.previousValue).toBe(2);
      expect(count.hasChanged()).toBe(true);
    });

    it('ignores reset after destroy', () => {
      const count = sp(0).persist('destroyed').build();
      count.setValue(5);
      count.destroy();
      count.reset();
      expect(count.value).toBe(5);
      expect(localStorage.getItem('destroyed')).toBe('5');
    });

    it('is not dirty after a reset that follows a restore', () => {
      localStorage.setItem('restored', '7');
      const count = sp(0).persist('restored').build();
      expect(count.value).toBe(7);
      count.reset();
      expect(count.value).toBe(0);
      expect(count.isDirty()).toBe(false);
    });

    it('returns to the source value read at build()', () => {
      const source = signal(1);
      const builder = enhance(source).withHistory();
      source.set(7);
      const count = builder.build();
      count.setValue(8);
      count.undo();
      expect(count.value).toBe(7);
      count.reset();
      expect(count.value).toBe(7);
    });
  });

  describe('storage events', () => {
    it('adds the value of another tab to history and clears redo', () => {
      const count = sp(0).persist('tabs').withHistory().build();
      count.subscribe(() => undefined);
      count.setValue(1);
      count.setValue(2);
      count.undo();
      receiveFromOtherTab('tabs', '7');
      count.redo();
      expect(count.value).toBe(7);
      count.undo();
      expect(count.value).toBe(1);
    });

    it('are read again after every subscriber left and one returned', () => {
      const count = sp(0).persist('tabs').build();
      count.subscribe(() => undefined)();
      count.subscribe(() => undefined);
      receiveFromOtherTab('tabs', '7');
      expect(count.value).toBe(7);
    });
  });

  describe('subscribers', () => {
    it('get a value once when they are added during its delivery', () => {
      const count = sp(0).build();
      const late: number[] = [];
      let isAdded = false;
      count.subscribe((value) => {
        if (value === 1 && !isAdded) {
          isAdded = true;
          count.subscribe((next) => late.push(next));
        }
      });
      count.setValue(1);
      expect(late).toEqual([1]);
    });

    it('of a piped signal leave the source when it is destroyed', () => {
      let runs = 0;
      const source = sp(1).build();
      const piped = source.pipe((input) => {
        runs++;
        return input;
      });
      piped.destroy();
      runs = 0;
      source.setValue(2);
      expect(runs).toBe(0);
    });
  });

  it('validates and stores writes made through writable', () => {
    const count = sp(1)
      .validate((value) => value > 0)
      .persist('writable')
      .build();
    expect(() => count.writable.set(-1)).toThrow();
    count.writable.set(3);
    expect(count.value).toBe(3);
    expect(localStorage.getItem('writable')).toBe('3');
  });

  describe('createSimple', () => {
    it('throws for an invalid option without onError', () => {
      const service = TestBed.inject(SignalPlusService);
      expect(() => service.createSimple(0, { debounce: -1 })).toThrowError(
        'Debounce time must be positive',
      );
    });

    it('keeps the other options when it reports one', () => {
      const onError = jasmine.createSpy('onError');
      const count = TestBed.inject(SignalPlusService).createSimple<number>(1, {
        debounce: -1,
        validator: (value: number) => value > 0,
        history: true,
        onError,
      });
      expect(onError).toHaveBeenCalledTimes(1);
      count.setValue(2);
      expect(() => count.setValue(-1)).toThrow();
      count.undo();
      expect(count.value).toBe(1);
    });
  });

  describe('transactions', () => {
    it('roll collections back with their history and storage', () => {
      const items = spCollection<{ id: number }>({
        idField: 'id',
        persist: 'items',
        withHistory: true,
      });
      items.add({ id: 1 });
      failTransaction(() => {
        items.add({ id: 2 });
        items.undo();
        items.undo();
      });
      expect(items.value()).toEqual([{ id: 1 }]);
      expect(items.canRedo()).toBe(false);
      expect(items.findById(1)).toEqual({ id: 1 });
      expect(JSON.parse(localStorage.getItem('items')!)).toEqual([{ id: 1 }]);
    });

    it('store a collection once when they commit', () => {
      const items = spCollection<{ id: number }>({
        idField: 'id',
        persist: 'items',
      });
      spTransaction(() => {
        items.add({ id: 1 });
        expect(localStorage.getItem('items')).toBeNull();
        items.add({ id: 2 });
      });
      expect(JSON.parse(localStorage.getItem('items')!).length).toBe(2);
    });

    it('keep a debounced edit made before them', fakeAsync(() => {
      const count = sp(0).debounce(100).build();
      count.setValue(1);
      failTransaction(() => count.setValue(2));
      tick(100);
      expect(count.value).toBe(1);
    }));

    it('restore previousValue', () => {
      const count = sp(1).build();
      count.setValue(2);
      failTransaction(() => count.setValue(3));
      expect(count.value).toBe(2);
      expect(count.previousValue).toBe(1);
    });

    it('commit or reject debounced writes as one', fakeAsync(() => {
      const other = sp(0).build();
      const count = sp(0)
        .validate((value) => value >= 0)
        .debounce(100)
        .build();
      spTransaction(() => count.setValue(1));
      expect(count.value).toBe(1);
      expect(() =>
        spTransaction(() => {
          other.setValue(1);
          count.setValue(-1);
        }),
      ).toThrow();
      tick(100);
      expect(other.value).toBe(0);
      expect(count.value).toBe(1);
    }));

    it('include debounced writes made by subscribers', fakeAsync(() => {
      const first = sp(0).debounce(100).build();
      const second = sp(0)
        .validate((value) => value < 5)
        .debounce(100)
        .build();
      first.subscribe((value) => {
        if (value > 0) {
          second.setValue(value);
        }
      });
      spTransaction(() => {
        second.setValue(1);
        first.setValue(2);
      });
      expect(second.value).toBe(2);
      expect(() =>
        spTransaction(() => {
          second.setValue(3);
          first.setValue(9);
        }),
      ).toThrow();
      tick(100);
      expect(first.value).toBe(2);
      expect(second.value).toBe(2);
    }));

    it('follow a long chain of debounced writes to its end', fakeAsync(() => {
      const chain = Array.from({ length: 300 }, () =>
        sp(0).debounce(100).build(),
      );
      chain
        .slice(1)
        .forEach((next, index) =>
          chain[index].subscribe((value) => value > 0 && next.setValue(value)),
        );
      const counter = sp(0).debounce(100).build();
      counter.subscribe(
        (value) => value > 0 && value < 300 && counter.setValue(value + 1),
      );
      spTransaction(() => {
        chain[0].setValue(1);
        counter.setValue(1);
      });
      expect(chain[299].value).toBe(1);
      expect(counter.value).toBe(300);
    }));

    it('fail when subscribers keep writing debounced values', fakeAsync(() => {
      const left = sp(0).debounce(100).build();
      const right = sp(0).debounce(100).build();
      left.subscribe((value) => value > 0 && right.setValue(value + 1));
      right.subscribe((value) => value > 0 && left.setValue(value + 1));
      expect(() => spTransaction(() => left.setValue(1))).toThrowError(
        /never settle/,
      );
      expect(left.value).toBe(0);
      expect(right.value).toBe(0);
      left.destroy();
      right.destroy();
    }));

    it('do not list a rejected write as modified', () => {
      const count = sp(0)
        .validate((value) => value >= 0)
        .build();
      spTransaction(() => {
        expect(() => count.setValue(-1)).toThrow();
        expect(spGetModifiedSignals()).toEqual([]);
      });
    });
  });

  describe('middleware', () => {
    it('is told about a rollback', () => {
      const count = sp(0).build();
      let latest: unknown;
      spUseMiddleware({
        name: 'mirror',
        onSet: ({ newValue }) => (latest = newValue),
        onRollback: ({ newValue }) => (latest = newValue),
      });
      failTransaction(() => count.setValue(1));
      expect(latest).toBe(0);
    });

    it('gets the real old value of a direct source write', () => {
      const source = signal(1);
      const count = TestBed.runInInjectionContext(() =>
        enhance(source).build(),
      );
      const seen: unknown[] = [];
      spUseMiddleware({
        name: 'record',
        onSet: ({ oldValue, newValue }) => seen.push([oldValue, newValue]),
      });
      source.set(7);
      expect(count.value).toBe(7);
      TestBed.flushEffects();
      expect(seen).toEqual([[1, 7]]);
    });

    it('still runs after one that removes itself', () => {
      let calls = 0;
      spUseMiddleware({
        name: 'once',
        onSet: () => {
          spRemoveMiddleware('once');
        },
      });
      spUseMiddleware({ name: 'next', onSet: () => calls++ });
      sp(0).build().setValue(1);
      expect(calls).toBe(1);
    });

    it('accepts two named analytics trackers', () => {
      const first = jasmine.createSpy('first');
      const second = jasmine.createSpy('second');
      spUseMiddleware(spAnalyticsMiddleware(first, 'first'));
      spUseMiddleware(spAnalyticsMiddleware(second, 'second'));
      sp(0).build().setValue(1);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
    });
  });

  describe('diagnostics', () => {
    it('stop recording a disabled debug label', () => {
      const secret = sp('a').debug('secret').build();
      spDebug.disable('secret');
      secret.setValue('b');
      expect(JSON.stringify(spDebug.exportState())).not.toContain('"b"');
    });

    it('drop the records of destroyed signals', () => {
      const injector = createEnvironmentInjector(
        [],
        TestBed.inject(EnvironmentInjector),
      );
      runInInjectionContext(injector, () =>
        sp(0).debug('owned').monitor({ label: 'owned' }).build(),
      );
      sp(0).debug('manual').monitor({ label: 'manual' }).build().destroy();
      injector.destroy();
      expect(spDebug.exportState()).toEqual([]);
      expect(spMonitor.exportMetrics()).toEqual([]);
    });

    it('use the slow threshold of each signal', () => {
      sp(0).monitor({ label: 'strict', slowThresholdMs: 1 }).build();
      sp(0).monitor({ label: 'default' }).build();
      spMonitor.recordUpdate('strict', 5);
      spMonitor.recordUpdate('default', 5);
      expect(spMonitor.getSlowSignals().map(({ name }) => name)).toEqual([
        'strict',
      ]);
    });
  });

  describe('builder options', () => {
    it('keeps only the current state with a history size of 0', () => {
      const count = sp(0).withHistory(0).build();
      count.setValue(1);
      count.setValue(2);
      expect(count.history()).toEqual([2]);
      count.undo();
      expect(count.value).toBe(2);
    });

    it('keeps error handlers after map', () => {
      const onError = jasmine.createSpy('onError');
      const text = sp(1)
        .onError(onError)
        .map(String)
        .validate((value) => value.length < 3)
        .build();
      expect(() => text.setValue('long')).toThrow();
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it('leaves the original builder alone when a mapped one gets a handler', () => {
      const onError = jasmine.createSpy('onError');
      const source = sp(1).validate((value) => value > 0);
      source.map(String).onError(onError);
      expect(() => source.build().setValue(-1)).toThrow();
      expect(onError).not.toHaveBeenCalled();
    });

    it('accepts negative values in a counter without a minimum', () => {
      const count = SignalPlusService.counter({ initial: -5 }).build();
      expect(count.isValid()).toBe(true);
      count.setValue(-6);
      expect(count.value).toBe(-6);
    });

    it('does not notify asyncErrors readers without async validators', () => {
      const count = sp(0).build();
      const errors = count.asyncErrors();
      count.setValue(1);
      expect(count.asyncErrors()).toBe(errors);
    });
  });

  describe('storing undefined', () => {
    const loadWithErrors = (key: string) => {
      const onError = jasmine.createSpy('onError');
      const restored = sp<number | undefined>(1)
        .persist(key)
        .withHistory(true)
        .onError(onError)
        .build();
      return { value: restored.value, errors: onError.calls.count() };
    };

    it('removes the key and starts from the default without an error', () => {
      const count = sp<number | undefined>(1).persist('none').build();
      count.setValue(2);
      count.setValue(undefined);
      expect(localStorage.getItem('none')).toBeNull();
      expect(loadWithErrors('none')).toEqual({ value: 1, errors: 0 });
    });

    it('does so with a stored history', () => {
      const count = sp<number | undefined>(1)
        .persist('none')
        .withHistory(true)
        .build();
      count.setValue(undefined);
      expect(loadWithErrors('none')).toEqual({ value: 1, errors: 0 });
    });

    it('ignores what an earlier version stored', () => {
      localStorage.setItem('none', 'undefined');
      expect(loadWithErrors('none')).toEqual({ value: 1, errors: 0 });
    });
  });

  it('does not share the asyncErrors array between signals', () => {
    const first = sp(0).build();
    const second = sp(0).build();
    first.asyncErrors().push('error');
    expect(second.asyncErrors()).toEqual([]);
    expect(second.isValid()).toBe(true);
    expect(sp(0).build().asyncErrors()).toEqual([]);

    const typed = sp('').debounce(1).build();
    expect(typed.isValid()).toBe(true);

    first.setValue(1);
    expect(first.asyncErrors()).toEqual([]);
  });

  describe('a write still waiting after its subscriber or owner has gone', () => {
    const build = () => sp(0).persist('late').debounce(100).build();
    const saveInOtherTab = (value: number): void => {
      localStorage.setItem('late', String(value));
      receiveFromOtherTab('late', String(value));
    };
    const spyOnListeners = () => {
      const count = (spy: jasmine.Spy) =>
        spy.calls.allArgs().filter(([type]) => type === 'storage').length;
      const added = spyOn(window, 'addEventListener').and.callThrough();
      const removed = spyOn(window, 'removeEventListener').and.callThrough();
      return () => count(added) - count(removed);
    };

    it('gives way to a newer value from another tab', fakeAsync(() => {
      const countListeners = spyOnListeners();
      const count = build();
      const unsubscribe = count.subscribe(() => undefined);
      count.setValue(1);
      unsubscribe();
      tick(50);
      saveInOtherTab(99);
      tick(100);
      expect(count.value).toBe(99);
      expect(localStorage.getItem('late')).toBe('99');
      expect(countListeners()).toBe(0);
    }));

    it('does so after its injection context is destroyed', fakeAsync(() => {
      const countListeners = spyOnListeners();
      const owner = createEnvironmentInjector(
        [],
        TestBed.inject(EnvironmentInjector),
      );
      const count = runInInjectionContext(owner, build);
      count.setValue(1);
      owner.destroy();
      saveInOtherTab(99);
      tick(100);
      expect(count.value).toBe(99);
      expect(countListeners()).toBe(0);
    }));

    it('does so when it was made after the last unsubscribe', fakeAsync(() => {
      const countListeners = spyOnListeners();
      const count = build();
      count.subscribe(() => undefined)();
      count.setValue(1);
      saveInOtherTab(99);
      tick(100);
      expect(count.value).toBe(99);
      expect(countListeners()).toBe(0);
    }));

    it('ignores a session storage entry with the same key', fakeAsync(() => {
      const count = build();
      count.setValue(1);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'late',
          newValue: '99',
          storageArea: sessionStorage,
        }),
      );
      expect(count.value).toBe(0);
      tick(100);
      expect(count.value).toBe(1);
      expect(localStorage.getItem('late')).toBe('1');
    }));

    it('wins over a value another tab stored before it', fakeAsync(() => {
      const count = build();
      localStorage.setItem('late', '98');
      localStorage.setItem('late', '99');
      count.setValue(1);
      receiveFromOtherTab('late', '98');
      expect(count.value).toBe(0);
      receiveFromOtherTab('late', '99');
      expect(count.value).toBe(99);
      tick(100);
      expect(count.value).toBe(1);
      expect(localStorage.getItem('late')).toBe('1');
    }));

    it('gives way to a newer value noticed after a rollback', fakeAsync(() => {
      const count = build();
      count.setValue(1);
      localStorage.setItem('late', '99');
      failTransaction(() => count.setValue(2));
      receiveFromOtherTab('late', '99');
      tick(200);
      expect(count.value).toBe(99);
      expect(localStorage.getItem('late')).toBe('99');
    }));

    it('still wins after a rollback over an older value', fakeAsync(() => {
      const count = build();
      localStorage.setItem('late', '99');
      count.setValue(1);
      failTransaction(() => count.setValue(2));
      receiveFromOtherTab('late', '99');
      tick(200);
      expect(count.value).toBe(1);
      expect(localStorage.getItem('late')).toBe('1');
    }));

    it('releases the listener once it is stored or cancelled', fakeAsync(() => {
      const countListeners = spyOnListeners();
      const stored = build();
      stored.subscribe(() => undefined)();
      stored.setValue(1);
      expect(countListeners()).toBe(1);
      tick(100);
      expect(localStorage.getItem('late')).toBe('1');
      expect(countListeners()).toBe(0);

      const destroyed = build();
      destroyed.setValue(2);
      destroyed.destroy();
      tick(100);
      expect(localStorage.getItem('late')).toBe('1');
      expect(countListeners()).toBe(0);
    }));
  });
});
