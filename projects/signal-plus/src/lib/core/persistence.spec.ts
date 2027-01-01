import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { spCollection } from '../utils/collection';
import { sp, spForm } from '../utils/create';
import { spFormGroup } from '../utils/form-group';
import { spStorageManager } from '../managers';
import { spTransaction } from '../utils/transactions';

describe('persisted state', () => {
  const key = 'persisted';
  const stored = () => JSON.parse(localStorage.getItem(key) ?? 'null');

  beforeEach(() => {
    TestBed.configureTestingModule({});
    localStorage.clear();
    spyOn(console, 'error');
  });

  afterEach(() => localStorage.clear());

  describe('transactions', () => {
    const fail = (work: () => void) =>
      expect(() =>
        spTransaction(() => {
          work();
          throw new Error('failed');
        }),
      ).toThrowError();

    it('keeps the stored value when a transaction rolls back', () => {
      const count = sp(1).persist(key).build();
      count.setValue(5);

      fail(() => count.setValue(99));

      expect(count.value).toBe(5);
      expect(sp(1).persist(key).build().value).toBe(5);
    });

    it('keeps the stored history when a transaction rolls back', () => {
      const count = sp(1).persist(key).withHistory(true).build();
      count.setValue(5);
      const before = stored();

      fail(() => {
        count.setValue(99);
        count.undo();
        count.reset();
      });

      expect(stored()).toEqual(before);
    });

    it('does not create a key for a rolled back first write', () => {
      const count = sp(1).persist(key).build();
      fail(() => count.setValue(99));
      expect(localStorage.getItem(key)).toBeNull();
    });

    it('stores the final value once when a transaction commits', () => {
      const count = sp(1).persist(key).build();
      const write = spyOn(Storage.prototype, 'setItem').and.callThrough();

      spTransaction(() => {
        count.setValue(2);
        count.setValue(3);
        expect(localStorage.getItem(key)).toBeNull();
      });

      expect(stored()).toBe(3);
      expect(write).toHaveBeenCalledTimes(1);
    });

    it('matches memory when a subscriber writes during the rollback', () => {
      const other = sp(0).persist('other').build();
      const first = sp(1).build();
      const second = sp(1).persist(key).build();
      second.setValue(5);
      first.subscribe((value) => {
        if (value === 1) {
          second.setValue(7);
          other.setValue(8);
        }
      });
      second.setValue(5);

      fail(() => {
        first.setValue(2);
        second.setValue(99);
      });

      expect(stored()).toBe(second.value);
      expect(JSON.parse(localStorage.getItem('other')!)).toBe(other.value);
    });
  });

  describe('undo and redo', () => {
    it('stores the value after undo and redo', () => {
      const count = sp(0).persist(key).withHistory(5).build();
      count.setValue(1);
      count.setValue(2);

      count.undo();
      expect(sp(0).persist(key).build().value).toBe(1);

      count.redo();
      expect(sp(0).persist(key).build().value).toBe(2);
    });

    it('stores the history after undo', () => {
      const count = sp(0).persist(key).withHistory(true).build();
      count.setValue(1);
      count.setValue(2);
      count.undo();

      const restored = sp(0).persist(key).withHistory(true).build();
      expect(restored.value).toBe(1);
      expect(restored.history()).toEqual([0, 1]);
    });
  });

  describe('objects that look like stored history', () => {
    const shapes: Record<string, object> = {
      'a value key': { value: 1, label: 'one' },
      'only a value key': { value: 1 },
      'value and history keys': { value: 1, history: ['a', 'b'] },
      'a history key': { history: [1], label: 'one' },
    };

    Object.entries(shapes).forEach(([name, state]) => {
      [false, true].forEach((withHistory) => {
        it(`restores state with ${name}${withHistory ? ' and history' : ''}`, () => {
          const build = () => {
            const builder = sp<object>({ empty: true }).persist(key);
            return (withHistory ? builder.withHistory(true) : builder).build();
          };
          build().setValue(state);

          const restored = build();
          expect(restored.value).toEqual(state);
          if (withHistory) {
            expect(restored.history()).toEqual([{ empty: true }, state]);
          }
        });
      });
    });

    it('applies state with a value key from another tab', () => {
      const option = sp<object>({}).persist(key).build();
      window.dispatchEvent(
        new StorageEvent('storage', {
          key,
          newValue: JSON.stringify({ value: 1, label: 'one' }),
        }),
      );
      expect(option.value).toEqual({ value: 1, label: 'one' });
      option.destroy();
    });

    it('still reads history stored by earlier versions', () => {
      localStorage.setItem(key, '{"value":2,"history":[0,1,2]}');
      const count = sp(0).persist(key).withHistory(true).build();
      expect(count.value).toBe(2);
      expect(count.history()).toEqual([0, 1, 2]);
      expect(sp(0).persist(key).build().value).toBe(2);
    });
  });

  describe('full storage', () => {
    beforeEach(() => {
      localStorage.setItem(key, '"saved"');
      localStorage.setItem('items', '[{"id":1}]');
      localStorage.setItem('ngx-signal-plus:managed', '"saved"');
      spyOn(Storage.prototype, 'setItem').and.throwError('QuotaExceededError');
    });

    it('restores a signal', () => {
      expect(sp('default').persist(key).build().value).toBe('saved');
    });

    it('restores a collection', () => {
      const items = spCollection<{ id: number }>({
        idField: 'id',
        persist: 'items',
      });
      expect(items.value()).toEqual([{ id: 1 }]);
    });

    it('loads and removes through the storage manager', () => {
      expect(spStorageManager.load<string>('managed')).toBe('saved');
      spStorageManager.remove('managed');
      expect(localStorage.getItem('ngx-signal-plus:managed')).toBeNull();
    });
  });

  describe('form groups', () => {
    const contact = () => ({
      age: sp(0)
        .validate((value: number) => value >= 0)
        .build(),
      name: spForm.text(''),
      address: spFormGroup({
        zip: sp(1)
          .validate((value: number) => value > 0)
          .build(),
        city: spForm.text(''),
      }),
    });

    it('restores every valid field when another one is invalid', () => {
      localStorage.setItem(
        key,
        JSON.stringify({
          age: -1,
          name: 'Alice',
          address: { zip: -5, city: 'Oslo' },
        }),
      );
      const form = spFormGroup(contact(), { persistKey: key });
      expect(form.value()).toEqual({
        age: 0,
        name: 'Alice',
        address: { zip: 1, city: 'Oslo' },
      } as never);
    });

    it('ignores stored data of the wrong shape', () => {
      ['null', '5', '"text"', '{"address":null}', '{"address":5}'].forEach(
        (data) => {
          localStorage.setItem(key, data);
          const form = spFormGroup(contact(), { persistKey: key });
          expect(form.value().age).toBe(0);
        },
      );
    });

    it('stores a debounced value once it lands', fakeAsync(() => {
      const form = spFormGroup(
        { name: spForm.text('', { debounce: 100 }) },
        { persistKey: key },
      );
      form.setValue({ name: 'Alice' });
      tick(100);
      expect(stored()).toEqual({ name: 'Alice' });
    }));

    it('restores a debounced value at once', () => {
      localStorage.setItem(key, '{"name":"Alice"}');
      const form = spFormGroup(
        { name: spForm.text('', { debounce: 100 }) },
        { persistKey: key },
      );
      expect(form.value().name).toBe('Alice');
    });

    it('stores writes made through a control, also in a nested group', () => {
      const controls = contact();
      const form = spFormGroup(controls, { persistKey: key });
      controls.name.setValue('Alice');
      expect(stored().name).toBe('Alice');

      controls.address.getControl('city').setValue('Oslo' as never);
      expect(stored().address.city).toBe('Oslo');
      expect(stored()).toEqual(form.value());
    });

    it('writes once per group update and not at all on creation', () => {
      const write = spyOn(Storage.prototype, 'setItem').and.callThrough();
      const form = spFormGroup(contact(), { persistKey: key });
      expect(write).not.toHaveBeenCalled();

      form.setValue({ age: 3, name: 'Alice' });
      expect(write).toHaveBeenCalledTimes(1);

      form.reset();
      expect(write).toHaveBeenCalledTimes(2);
    });

    it('stores what the form holds when an update is partly rejected', () => {
      const form = spFormGroup(
        {
          name: spForm.text(''),
          age: sp(0)
            .validate((value: number) => value >= 0)
            .build(),
        },
        { persistKey: key },
      );
      expect(() => form.setValue({ name: 'Alice', age: -1 })).toThrowError();
      expect(stored()).toEqual(form.value());
    });

    it('matches the form after a rolled back transaction', () => {
      const form = spFormGroup({ name: spForm.text('') }, { persistKey: key });
      form.setValue({ name: 'Alice' });
      expect(() =>
        spTransaction(() => {
          form.setValue({ name: 'Bob' });
          throw new Error('failed');
        }),
      ).toThrowError();
      expect(form.value().name).toBe('Alice');
      expect(stored()).toEqual({ name: 'Alice' });
    });

    it('stores the values the controls have after reset', () => {
      const name = spForm.text('');
      name.setValue('preset');
      const form = spFormGroup({ name }, { persistKey: key });
      form.reset();
      expect(stored()).toEqual(form.value());
      expect(form.isDirty()).toBe(false);
    });
  });
});

describe('markAsPristine', () => {
  const create = () => {
    const street = spForm.text('');
    const name = spForm.text('');
    return {
      name,
      street,
      form: spFormGroup({ name, address: spFormGroup({ street }) }),
    };
  };

  it('keeps the values the user entered', () => {
    const { form, name, street } = create();
    name.setValue('Alice');
    street.setValue('Main');
    expect(form.isDirty()).toBe(true);

    form.markAsPristine();

    expect(form.isDirty()).toBe(false);
    expect(form.value()).toEqual({
      name: 'Alice',
      address: { street: 'Main' },
    } as never);
  });

  it('measures later edits from the accepted values', () => {
    const { form, name } = create();
    name.setValue('Alice');
    form.markAsPristine();

    name.setValue('Bob');
    expect(form.isDirty()).toBe(true);
    name.setValue('Alice');
    expect(form.isDirty()).toBe(false);
  });

  it('clears an explicit dirty mark', () => {
    const { form } = create();
    form.markAsDirty();
    expect(form.isDirty()).toBe(true);
    form.markAsPristine();
    expect(form.isDirty()).toBe(false);
  });

  it('still resets to the original values', () => {
    const { form, name } = create();
    name.setValue('Alice');
    form.markAsPristine();
    form.reset();
    expect(name.value).toBe('');
    expect(form.isDirty()).toBe(false);
  });
});
