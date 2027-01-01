import {
  computed,
  createEnvironmentInjector,
  EnvironmentInjector,
  runInInjectionContext,
  signal,
} from '@angular/core';
import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { StorageManager } from '../managers/storage-manager';
import { SpErrorCode } from '../models/errors.model';
import { SignalPlus } from '../models/signal-plus.model';
import { map as spMap, take as spTake } from '../operators/signal-operators';
import { spAsync } from './async-state';
import { spCollection } from './collection';
import { spComputed } from './computed';
import { sp, spForm } from './create';
import { spEffect } from './effect';
import { spCreateError } from './errors';
import { spFormGroup } from './form-group';
import { validators as spValidators } from './presets';
import { spTransaction } from './transactions';
import { shareStructure } from './values';

interface Item {
  id: number;
  name?: string;
  tags?: string[];
}

const createItems = (ids: number[], maxHistory?: number) =>
  spCollection<Item>({
    idField: 'id',
    initialValue: ids.map((id) => ({ id })),
    withHistory: true,
    maxHistory,
  });

describe('utility edge cases', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  describe('spCollection', () => {
    it('follows an item whose id changes', () => {
      const items = createItems([1]);
      expect(items.update(1, { id: 2 })).toBe(true);
      expect(items.findById(1)).toBeUndefined();
      expect(items.findById(2)).toEqual({ id: 2 });
      expect(items.remove(2)).toBe(true);
    });

    it('refuses an id that another item has', () => {
      const items = createItems([1, 2]);
      expect(items.update(1, { id: 2 })).toBe(false);
      expect(items.value()).toEqual([{ id: 1 }, { id: 2 }]);
    });

    it('applies every change for a repeated id', () => {
      const items = createItems([1]);
      const updated = items.updateMany([
        { id: 1, changes: { name: 'a' } },
        { id: 1, changes: { tags: ['x'] } },
      ]);
      expect(updated).toBe(2);
      expect(items.value()).toEqual([{ id: 1, name: 'a', tags: ['x'] }]);
    });

    it('keeps history apart from items edited in place', () => {
      const items = createItems([1]);
      items.update(1, { tags: ['saved'] });
      items.value()[0].tags!.push('edited');
      items.add({ id: 2 });
      items.undo();
      expect(items.value()).toEqual([{ id: 1, tags: ['saved'] }]);
      items.value()[0].tags!.push('edited');
      items.redo();
      items.undo();
      expect(items.value()).toEqual([{ id: 1, tags: ['saved'] }]);
    });

    it('limits undo to maxHistory', () => {
      const items = createItems([], 1);
      items.add({ id: 1 });
      items.add({ id: 2 });
      expect(items.undo()).toBe(true);
      expect(items.undo()).toBe(false);
    });
  });

  describe('spFormGroup', () => {
    it('shows the message of the validator', () => {
      const name = sp('')
        .validate((value) => (value ? true : 'Name is required'))
        .build();
      expect(spFormGroup({ name }).errors()['name']).toEqual([
        'Name is required',
      ]);
    });

    it('applies nothing when one value is rejected', () => {
      const form = spFormGroup(
        {
          first: sp('').build(),
          address: spFormGroup({ city: sp('').build() }),
          age: sp(0)
            .validate((value) => value >= 0)
            .build(),
        },
        { persistKey: 'atomic' },
      );
      form.setValue({ first: 'Ann' });
      const before = localStorage.getItem('atomic');
      expect(() =>
        form.setValue({ first: 'Bea', address: { city: 'Oslo' }, age: -1 }),
      ).toThrow();
      expect(form.value()).toEqual({
        first: 'Ann',
        address: { city: '' },
        age: 0,
      });
      expect(localStorage.getItem('atomic')).toBe(before);
    });

    it('applies nothing when debounced input is rejected', fakeAsync(() => {
      const onError = jasmine.createSpy('onError');
      const age = sp(0)
        .validate((value) => value >= 0)
        .onError(onError)
        .debounce(100)
        .build();
      const form = spFormGroup(
        {
          first: sp('').build(),
          city: spForm.text('', { debounce: 100 }),
          age,
          email: spForm.email('a@b.co', { debounce: 100 }),
        },
        { persistKey: 'atomic' },
      );
      const initial = form.value();
      expect(() =>
        form.setValue({ first: 'Ann', city: 'Oslo', age: -1 }),
      ).toThrow();
      expect(() =>
        form.setValue({ first: 'Ann', city: 'Oslo', email: 'bad' }),
      ).toThrowError('Invalid email format');
      tick(100);
      expect(form.value()).toEqual(initial);
      expect(JSON.parse(localStorage.getItem('atomic')!)).toEqual(initial);
      expect(onError).toHaveBeenCalledTimes(1);

      form.setValue({ first: 'Ann', city: 'Oslo', age: 3 });
      expect(form.value().city).toBe('');
      tick(100);
      expect(form.value().city).toBe('Oslo');
      expect(form.value().age).toBe(3);
    }));

    describe('with validators that read another field', () => {
      const createLimited = (limitDebounce: number, isNested = false) => {
        const limit = sp(5).debounce(limitDebounce).build();
        const amount = sp(1)
          .validate((value) => value <= limit.value)
          .debounce(100)
          .build();
        const form = spFormGroup<Record<string, unknown>>(
          (isNested
            ? { inner: spFormGroup({ amount }), limit }
            : { amount, limit }) as never,
        );
        return { form, limit, amount };
      };

      [0, 50].forEach((limitDebounce) => {
        it(`accepts a new limit together with its amount (${limitDebounce} ms)`, fakeAsync(() => {
          const { form, limit, amount } = createLimited(limitDebounce);
          const seen: number[] = [];
          limit.subscribe((value) => seen.push(value));
          form.setValue({ amount: 8, limit: 10 });
          expect(limit.value).toBe(limitDebounce ? 5 : 10);
          expect(amount.value).toBe(1);
          tick(100);
          expect(limit.value).toBe(10);
          expect(amount.value).toBe(8);
          expect(seen).toEqual([5, 10]);
        }));

        it(`accepts it in a nested group (${limitDebounce} ms)`, fakeAsync(() => {
          const { form, amount } = createLimited(limitDebounce, true);
          form.setValue({ inner: { amount: 8 }, limit: 10 });
          tick(100);
          expect(amount.value).toBe(8);
        }));
      });

      it('counts input that was typed earlier', fakeAsync(() => {
        const { form, limit, amount } = createLimited(50);
        limit.setValue(10);
        form.setValue({ amount: 8 });
        tick(100);
        expect(amount.value).toBe(8);
      }));

      it('submits input in the order its delays would end', fakeAsync(() => {
        const { form, limit, amount } = createLimited(50);
        amount.setValue(8);
        limit.setValue(10);
        expect(form.submit()).toEqual({ amount: 8, limit: 10 });
      }));

      it('commits a transaction in that order', fakeAsync(() => {
        const { limit, amount } = createLimited(50);
        spTransaction(() => {
          amount.setValue(8);
          limit.setValue(10);
        });
        expect([limit.value, amount.value]).toEqual([10, 8]);
      }));

      it('still refuses an amount over the new limit', fakeAsync(() => {
        const { form, limit, amount } = createLimited(50);
        expect(() => form.setValue({ amount: 12, limit: 10 })).toThrow();
        tick(100);
        expect(limit.value).toBe(5);
        expect(amount.value).toBe(1);
      }));
    });

    it('resets each control once', () => {
      const name = spForm.text('');
      const form = spFormGroup({ name });
      form.setValue({ name: 'Ann' });
      const seen: string[] = [];
      name.subscribe((value) => seen.push(value));
      seen.length = 0;
      form.reset();
      expect(seen).toEqual(['']);
    });

    it('shares touched and dirty state between groups', () => {
      const name = spForm.text('');
      const left = spFormGroup({ name });
      const right = spFormGroup({ name });
      expect(right.isTouched()).toBe(false);
      left.markAsTouched();
      left.markAsDirty();
      expect(right.isTouched()).toBe(true);
      expect(right.isDirty()).toBe(true);
    });

    it('infers the values of nested groups', () => {
      const form = spFormGroup({
        address: spFormGroup({ city: spForm.text('Oslo') }),
      });
      const city: string = form.value().address.city;
      expect(city).toBe('Oslo');
    });
  });

  describe('spComputed', () => {
    it('is current right after a source write', () => {
      TestBed.runInInjectionContext(() => {
        const first = signal('John');
        const full = spComputed(() => `${first()} Doe`);
        first.set('Jane');
        expect(full.value).toBe('Jane Doe');
        expect(full.previousValue).toBe('John Doe');
      });
    });

    it('sees a changed Set', () => {
      TestBed.runInInjectionContext(() => {
        const tags = signal(['a']);
        const unique = spComputed(() => new Set(tags()));
        tags.set(['a', 'b']);
        expect(unique.value.size).toBe(2);
      });
    });

    it('can be undone until its source changes', () => {
      TestBed.runInInjectionContext(() => {
        const source = signal(1);
        const derived = spComputed(() => source());
        TestBed.flushEffects();
        source.set(2);
        derived.undo();
        expect(derived.value).toBe(1);
        TestBed.flushEffects();
        expect(derived.value).toBe(1);
        source.set(3);
        expect(derived.value).toBe(3);
      });
    });

    it('subscribes outside an injection context', () => {
      const derived = TestBed.runInInjectionContext(() => spComputed(() => 1));
      expect(() => derived.subscribe(() => undefined)()).not.toThrow();
    });

    it('calls subscribers for its own changes only', () => {
      const other = signal(0);
      const source = signal(1);
      const seen: number[] = [];
      const derived = TestBed.runInInjectionContext(() =>
        spComputed(() => source()),
      );
      derived.subscribe((value) => seen.push(value + other()));
      TestBed.flushEffects();
      other.set(10);
      TestBed.flushEffects();
      expect(seen).toEqual([1]);
    });

    it('refuses writes through writable', () => {
      TestBed.runInInjectionContext(() => {
        const derived = spComputed(() => 1) as unknown as SignalPlus<number>;
        expect(() => derived.writable.set(5)).toThrowError(/SRC_001/);
        expect(derived.value).toBe(1);
      });
    });
  });

  it('stops a debounced spEffect when its owner is destroyed', fakeAsync(() => {
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector),
    );
    let runs = 0;
    runInInjectionContext(injector, () =>
      spEffect(() => runs++, { debounce: 100 }),
    );
    TestBed.flushEffects();
    injector.destroy();
    tick(100);
    expect(runs).toBe(0);
  }));

  describe('spAsync', () => {
    it('cancels the automatic fetch on reset', fakeAsync(() => {
      const fetcher = jasmine.createSpy('fetcher').and.resolveTo('server');
      const state = spAsync({
        fetcher,
        initialValue: 'initial',
        autoFetch: true,
      });
      state.reset();
      tick(10);
      expect(fetcher).not.toHaveBeenCalled();
      expect(state.data()).toBe('initial');
    }));

    it('keeps mutated data when an older fetch ends', fakeAsync(() => {
      let reply!: (value: string) => void;
      const state = spAsync<string>({
        fetcher: () => new Promise((resolve) => (reply = resolve)),
        initialValue: 'initial',
      });
      state.refetch();
      state.mutate('newer');
      expect(state.loading()).toBe(false);
      reply('older');
      tick();
      expect(state.data()).toBe('newer');
    }));

    it('reuses a cached null', fakeAsync(() => {
      const fetcher = jasmine.createSpy('fetcher').and.resolveTo(null);
      const state = spAsync<string | null>({
        fetcher,
        initialValue: null,
        cacheTime: 60000,
      });
      state.refetch();
      tick();
      state.refetch();
      tick();
      expect(fetcher).toHaveBeenCalledTimes(1);
    }));
  });

  describe('shareStructure', () => {
    it('keeps equal parts and replaces changed ones', () => {
      const previous = { a: { x: 1 }, b: [1, 2], c: 1 };
      const shared = shareStructure(previous, { a: { x: 1 }, b: [1, 3], c: 1 });
      expect(shared.a).toBe(previous.a);
      expect(shared.b).toEqual([1, 3]);
      expect(shareStructure(previous, { a: { x: 1 }, b: [1, 2], c: 1 })).toBe(
        previous,
      );
    });

    it('does not let a response change the prototype', () => {
      const parse = (text: string): { id: number; isAdmin?: boolean } =>
        JSON.parse(text);
      const unsafe = '{"id":2,"__proto__":{"isAdmin":true}}';
      const first = shareStructure(parse('{"id":1}'), parse(unsafe));
      const second = shareStructure(first, parse(unsafe.replace('2', '3')));
      for (const shared of [first, second]) {
        expect(shared.isAdmin).toBeUndefined();
        expect(Object.getPrototypeOf(shared)).toBe(Object.prototype);
        expect(Object.keys(shared)).toEqual(['id', '__proto__']);
      }
    });

    it('follows a named property of an array', () => {
      const page = (
        ids: number[],
        total?: number,
      ): number[] & { total?: number } =>
        Object.assign([...ids], total === undefined ? {} : { total });
      const first = shareStructure(page([1], 1), page([1, 2], 2));
      expect(Object.keys(first)).toEqual(['0', '1', 'total']);
      first.total = 5;
      expect(first.total).toBe(5);
      expect(shareStructure(first, page([1, 2])).total).toBeUndefined();
    });

    it('drops a symbol property that the new data no longer has', () => {
      const tag = Symbol('tag');
      const previous: { id: number; [tag]?: string } = { id: 1, [tag]: 'old' };
      const shared = shareStructure(previous, { id: 1 });
      expect(Object.getOwnPropertySymbols(shared)).toEqual([]);
      expect(shared).toEqual({ id: 1 });
    });

    it('returns an editable copy of frozen data and keeps a null prototype', () => {
      const next = Object.freeze(
        Object.assign(Object.create(null) as Record<string, number>, { a: 2 }),
      );
      const previous = Object.assign(
        Object.create(null) as Record<string, number>,
        { a: 1 },
      );
      const shared = shareStructure<Record<string, number>>(previous, next);
      shared['a'] = 3;
      expect(shared['a']).toBe(3);
      expect(Object.getPrototypeOf(shared)).toBeNull();
    });

    it('notices a missing key and leaves cyclic data alone', () => {
      const next: { a?: number; self?: unknown } = {};
      expect('a' in shareStructure({ a: undefined }, next)).toBe(false);
      next.self = next;
      const previous: { self?: unknown } = {};
      previous.self = previous;
      expect(shareStructure(previous, next)).toBe(next);
    });
  });

  it('infers the result of pipe()', () => {
    const count = sp(2).build();
    const label = count.pipe(
      spMap((value) => value * 2),
      spMap((value) => `#${value.toFixed(0)}`),
    );
    const text: string = label.value;
    expect(text).toBe('#4');
  });

  it('respects a maxLength of 0', () => {
    const text = spForm.text('', { maxLength: 0 });
    expect(() => text.setValue('a')).toThrow();
    expect(text.value).toBe('');
  });

  it('matches a global or sticky pattern every time', () => {
    const isLetters = spValidators.string.pattern(/[a-z]+/g);
    const startsWithLetter = spValidators.string.pattern(/[a-z]/y);
    expect([isLetters('abc'), isLetters('abc')]).toEqual([true, true]);
    expect([startsWithLetter('ab'), startsWithLetter('ab')]).toEqual([
      true,
      true,
    ]);
    expect(startsWithLetter('1a')).toBe(false);
  });

  it('formats an error about a value JSON cannot hold', () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    const describeError = (currentValue: unknown) =>
      spCreateError(SpErrorCode.VAL_001, { currentValue }).message;
    expect(describeError(BigInt(5))).toContain('Current value: 5');
    expect(describeError(circular)).toContain('Current value: [object Object]');
  });

  it('removes a saved key when the new value is undefined', () => {
    const onConsoleError = spyOn(console, 'error');
    StorageManager.save('draft', { id: 1 });
    StorageManager.save('draft', undefined);
    expect(StorageManager.load('draft')).toBeUndefined();
    expect(localStorage.length).toBe(0);
    expect(onConsoleError).not.toHaveBeenCalled();
  });

  it('stops reading the source once spTake has its values', () => {
    const reads = jasmine.createSpy('reads');
    const source = signal(1);
    const observed = computed(() => {
      reads();
      return source();
    });
    const taken = TestBed.runInInjectionContext(() =>
      spTake<number>(2)(observed),
    );
    TestBed.flushEffects();
    source.set(2);
    TestBed.flushEffects();
    source.set(3);
    TestBed.flushEffects();
    reads.calls.reset();
    source.set(4);
    TestBed.flushEffects();
    expect(reads).not.toHaveBeenCalled();
    expect(taken()).toBe(2);
  });
});
