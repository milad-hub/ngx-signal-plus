import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { sp, spForm } from './create';
import { spFormGroup } from './form-group';
import { spClearMiddleware, spUseMiddleware } from './middleware';
import { spTransaction } from './transactions';

const commitRejected = (ms: number) => {
  try {
    tick(ms);
  } catch {
    return;
  }
};

describe('debounced form input', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({});
    spyOn(console, 'error');
  });

  describe('submit and validate', () => {
    it('submits the text still waiting for the debounce', fakeAsync(() => {
      const name = spForm.text('old', { debounce: 100 });
      const form = spFormGroup({ name });
      name.setValue('new');

      expect(form.submit()).toEqual({ name: 'new' });
      tick(100);
      expect(name.value).toBe('new');
    }));

    it('applies pending input in nested groups', fakeAsync(() => {
      const city = spForm.text('old', { debounce: 100 });
      const form = spFormGroup({ address: spFormGroup({ city }) });
      city.setValue('new');
      expect(form.submit()).toEqual({ address: { city: 'new' } } as never);
    }));

    it('keeps refusing while the last input was rejected', fakeAsync(() => {
      const name = spForm.text('valid', { minLength: 3, debounce: 100 });
      const form = spFormGroup({ name });
      name.setValue('x');

      expect(form.submit()).toBeNull();
      expect(form.submit()).toBeNull();
      expect(form.validate()).toBe(false);

      name.setValue('fixed');
      expect(form.submit()).toEqual({ name: 'fixed' });
    }));

    it('validates the pending input', fakeAsync(() => {
      const name = spForm.text('valid', { minLength: 3, debounce: 100 });
      const form = spFormGroup({ name });
      name.setValue('x');
      expect(form.validate()).toBe(false);
    }));
  });

  describe('subscribers that act during a commit', () => {
    it('may validate the form without losing the input', fakeAsync(() => {
      [
        spForm.text('old', { debounce: 100 }),
        spForm.email('old@a.com', { debounce: 100 }),
      ].forEach((field) => {
        const form = spFormGroup({ field });
        field.subscribe(() => form.validate());
        field.setValue('new@a.com');

        expect(form.submit()).toEqual({ field: 'new@a.com' });
        field.setValue('later@a.com');
        tick(100);
        expect(field.value).toBe('later@a.com');
      });
    }));

    it('may write again and have that write applied', fakeAsync(() => {
      const name = spForm.text('old', { debounce: 100 });
      const form = spFormGroup({ name });
      name.subscribe((value) => {
        if (value === 'new') {
          name.setValue('newer');
        }
      });
      name.setValue('new');
      expect(form.submit()).toEqual({ name: 'new' });
      expect(form.submit()).toEqual({ name: 'newer' });
    }));

    it('leaves nothing pending after destroy', fakeAsync(() => {
      const name = spForm.text('old', { debounce: 100 });
      name.subscribe((value) => {
        if (value === 'new') {
          name.setValue('newer');
        }
      });
      name.setValue('new');
      tick(100);
      name.destroy();
      tick(100);
      expect(name.value).toBe('new');
    }));
  });

  describe('error handlers and middleware that act during a commit', () => {
    const createCount = (onError: () => void) =>
      sp(1)
        .validate((value: number) => value > 0)
        .onError(onError)
        .debounce(100)
        .build();

    it('cannot submit the old value from an error handler', fakeAsync(() => {
      const results: unknown[] = [];
      const errors: string[][] = [];
      const count = createCount(() => {
        results.push(form.submit());
        errors.push(count.errors());
      });
      const form = spFormGroup({ count });

      count.setValue(-1);
      expect(form.submit()).toBeNull();
      count.setValue(-2);
      commitRejected(100);

      expect(results.length).toBeGreaterThan(1);
      expect(results.every((result) => result === null)).toBe(true);
      expect(errors[0]).toEqual(['Validation failed']);
    }));

    it('cannot submit the old value when a transform fails', fakeAsync(() => {
      const results: unknown[] = [];
      const count = sp(1)
        .transform((value: number) => {
          if (value < 0) {
            throw new Error('negative');
          }
          return value;
        })
        .onError(() => results.push(form.submit()))
        .debounce(100)
        .build();
      const form = spFormGroup({ count });

      count.setValue(-1);
      commitRejected(100);
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((result) => result === null)).toBe(true);
      expect(count.errors()).toEqual(['negative']);
    }));

    it('lets an error handler reset the field', fakeAsync(() => {
      const count = createCount(() => count.reset());
      count.setValue(-1);
      commitRejected(100);
      expect(count.value).toBe(1);
      expect(count.isValid()).toBe(true);
    }));

    it('cannot submit the old value from middleware', fakeAsync(() => {
      const count = createCount(() => undefined);
      const email = spForm.email('a@b.com', { debounce: 100 });
      const form = spFormGroup({ count, email });
      const results: unknown[] = [];
      spUseMiddleware({
        name: 'submitter',
        onSet: () => results.push(form.submit()),
      });

      count.setValue(2);
      tick(100);
      email.setValue('c@d.com');
      tick(100);
      spClearMiddleware();

      expect(results).toEqual([null, null]);
      expect(form.submit()).toEqual({ count: 2, email: 'c@d.com' });
    }));

    describe('with a validator that throws', () => {
      const createThrowing = (onFirstError: () => void) => {
        let isHandled = false;
        return sp(1)
          .validate((value: number) => {
            if (value < 0) {
              throw new Error('negative');
            }
            return true;
          })
          .onError(() => {
            if (!isHandled) {
              isHandled = true;
              onFirstError();
            }
          })
          .debounce(100)
          .build();
      };

      it('keeps a reset made by the error handler', fakeAsync(() => {
        const count = createThrowing(() => count.reset());
        count.setValue(-1);
        commitRejected(100);
        expect(count.value).toBe(1);
        expect(count.errors()).toEqual([]);
        expect(count.isValid()).toBe(true);
      }));

      it('keeps a retry made by the error handler', fakeAsync(() => {
        const count = createThrowing(() => {
          count.setValue(5);
          form.validate();
        });
        const form = spFormGroup({ count });
        count.setValue(-1);
        commitRejected(100);
        expect(count.errors()).toEqual([]);
        expect(form.submit()).toEqual({ count: 5 });
      }));

      it('stays invalid when the handler does nothing', fakeAsync(() => {
        const count = createThrowing(() => undefined);
        count.setValue(-1);
        commitRejected(100);
        expect(count.errors()).toEqual(['negative']);
      }));

      it('stays invalid when the handler rolls its retry back', fakeAsync(() => {
        const count = createThrowing(() => {
          try {
            spTransaction(() => {
              count.reset();
              throw new Error('rollback');
            });
          } catch {
            return;
          }
        });
        count.setValue(-1);
        commitRejected(100);
        expect(count.errors()).toEqual(['negative']);
      }));
    });

    const createRollbackCase = () => {
      const count = sp(1).debounce(100).build();
      const email = spForm.email('a@b.com', { debounce: 100 });
      const form = spFormGroup({ count, email });
      const results: unknown[] = [];
      const write = (value: unknown) =>
        typeof value === 'number' ? count.reset() : email.reset();
      return { count, email, form, results, write };
    };

    it('cannot submit the old value after middleware rolls back', fakeAsync(() => {
      const { count, email, form, results, write } = createRollbackCase();
      spUseMiddleware({
        name: 'rollback',
        onSet: ({ newValue }) => {
          try {
            spTransaction(() => {
              write(newValue);
              throw new Error('rollback');
            });
          } catch {
            results.push(form.submit());
          }
        },
      });

      count.setValue(2);
      tick(100);
      email.setValue('c@d.com');
      tick(100);
      spClearMiddleware();

      expect(results).toEqual([null, null]);
      expect(form.submit()).toEqual({ count: 2, email: 'c@d.com' });
    }));

    const failAfterSubmit = (form: { submit: () => unknown }) =>
      expect(() =>
        spTransaction(() => {
          form.submit();
          throw new Error('failed');
        }),
      ).toThrowError(/failed/);

    [false, true].forEach((hasMiddleware) => {
      describe(`when a transaction fails after submit, ${hasMiddleware ? 'with' : 'without'} middleware writes`, () => {
        const useWriter = (write: (value: unknown) => void) => {
          if (hasMiddleware) {
            spUseMiddleware({
              name: 'writer',
              onSet: ({ newValue }) => write(newValue),
            });
          }
        };

        it('keeps the typed input waiting', fakeAsync(() => {
          const { count, email, form, write } = createRollbackCase();
          useWriter(write);
          count.setValue(2);
          email.setValue('c@d.com');

          failAfterSubmit(form);
          spClearMiddleware();

          expect(form.value()).toEqual({ count: 1, email: 'a@b.com' });
          expect(form.isValid()).toBe(true);
          tick(100);
          expect(form.submit()).toEqual({ count: 2, email: 'c@d.com' });
        }));

        it('keeps an earlier rejection', fakeAsync(() => {
          const name = spForm.text('valid', { minLength: 3, debounce: 100 });
          const email = spForm.email('a@b.com', { debounce: 100 });
          const form = spFormGroup({ name, email });
          name.setValue('x');
          commitRejected(100);
          email.setValue('bad');
          tick(100);
          const nameErrors = name.errors();
          useWriter((value) =>
            String(value).includes('@') ? email.reset() : name.reset(),
          );
          name.setValue('newer');
          email.setValue('c@d.com');

          failAfterSubmit(form);
          spClearMiddleware();

          expect(name.errors()).toEqual(nameErrors);
          expect(name.isValid()).toBe(false);
          expect(email.isValid()).toBe(false);
          expect(form.submit()).toEqual({ name: 'newer', email: 'c@d.com' });
        }));

        it('refuses once the restored input is cancelled', fakeAsync(() => {
          const name = spForm.text('valid', { minLength: 3, debounce: 100 });
          const form = spFormGroup({ name });
          name.setValue('x');
          commitRejected(100);
          useWriter(() => name.reset());
          name.setValue('newer');

          failAfterSubmit(form);
          spClearMiddleware();
          name._clearPendingOperations?.();

          expect(form.submit()).toBeNull();
        }));
      });
    });

    (['reset', 'undo', 'redo'] as const).forEach((action) => {
      it(`keeps the typed input waiting when ${action} runs first`, fakeAsync(() => {
        const count = sp(1).withHistory().debounce(100).build();
        [2, 3].forEach((value) => {
          count.setValue(value);
          tick(100);
        });
        count.undo();
        const { value, history } = {
          value: count.value,
          history: count.history(),
        };
        count.setValue(9);

        expect(() =>
          spTransaction(() => {
            count[action]();
            expect(count.value).not.toBe(value);
            throw new Error('failed');
          }),
        ).toThrowError(/failed/);

        expect(count.value).toBe(value);
        expect(count.history()).toEqual(history);
        tick(100);
        expect(count.value).toBe(9);
      }));
    });

    it('still refuses a bad email after a reset is rolled back', fakeAsync(() => {
      const email = spForm.email('a@b.com', { debounce: 100 });
      const form = spFormGroup({ email });
      email.setValue('bad');

      expect(() =>
        spTransaction(() => {
          form.reset();
          form.submit();
          throw new Error('failed');
        }),
      ).toThrowError(/failed/);

      expect(form.submit()).toBeNull();
    }));

    it('does not schedule input for a field destroyed in the transaction', fakeAsync(() => {
      const count = sp(1).debounce(100).build();
      const form = spFormGroup({ count });
      count.setValue(2);
      expect(() =>
        spTransaction(() => {
          form.submit();
          count.destroy();
          throw new Error('failed');
        }),
      ).toThrowError(/failed/);
      tick(100);
      expect(count.value).toBe(1);
    }));
  });

  describe('rollback', () => {
    const fields = {
      text: () => ({
        field: spForm.text('valid', { minLength: 3, debounce: 100 }),
        bad: 'x',
        good: 'other',
      }),
      email: () => ({
        field: spForm.email('a@b.com', { debounce: 100 }),
        bad: 'x',
        good: 'c@d.com',
      }),
    };

    Object.entries(fields).forEach(([name, create]) => {
      it(`keeps an earlier rejection of a ${name} field`, fakeAsync(() => {
        const { field, bad, good } = create();
        const form = spFormGroup({ field });
        field.setValue(bad);
        commitRejected(100);
        expect(form.submit()).toBeNull();

        expect(() =>
          spTransaction(() => {
            field.setValue(good);
            expect(form.submit()).toEqual({ field: good });
            throw new Error('failed');
          }),
        ).toThrowError();

        expect(field.isValid()).toBe(false);
        expect(field.errors().length).toBe(1);
        expect(form.submit()).toBeNull();
      }));

      it(`drops a rejection made inside the transaction by a ${name} field`, fakeAsync(() => {
        const { field, bad } = create();
        const form = spFormGroup({ field });
        const before = field.value;

        expect(() =>
          spTransaction(() => {
            field.setValue(bad);
            expect(form.submit()).toBeNull();
            throw new Error('failed');
          }),
        ).toThrowError();

        expect(field.isValid()).toBe(true);
        expect(form.submit()).toEqual({ field: before });
      }));
    });
  });

  describe('rejected input', () => {
    const create = () =>
      sp(1)
        .validate((value: number) => value > 0)
        .withHistory(5)
        .debounce(100)
        .build();

    it('marks the signal invalid and keeps its value', fakeAsync(() => {
      const count = create();
      count.setValue(-1);
      commitRejected(100);

      expect(count.value).toBe(1);
      expect(count.isValid()).toBe(false);
      expect(count.validate()).toBe(false);
      expect(count.errors().length).toBe(1);
    }));

    it('is cleared by an accepted write', fakeAsync(() => {
      const count = create();
      count.setValue(-1);
      commitRejected(100);
      count.setValue(2);
      tick(100);
      expect(count.isValid()).toBe(true);
      expect(count.errors()).toEqual([]);
    }));

    it('is cleared by writing the current value again', fakeAsync(() => {
      const count = sp(1)
        .validate((value: number) => value > 0)
        .distinct()
        .debounce(100)
        .build();
      count.setValue(-1);
      commitRejected(100);
      count.setValue(1);
      tick(100);
      expect(count.isValid()).toBe(true);
    }));

    it('is cleared by reset and undo', fakeAsync(() => {
      const count = create();
      count.setValue(2);
      tick(100);
      count.setValue(-1);
      commitRejected(100);
      count.undo();
      expect(count.isValid()).toBe(true);

      count.setValue(-1);
      commitRejected(100);
      count.reset();
      expect(count.isValid()).toBe(true);
    }));

    it('does not affect signals without a debounce', () => {
      const count = sp(1)
        .validate((value: number) => value > 0)
        .build();
      expect(() => count.setValue(-1)).toThrowError();
      expect(count.isValid()).toBe(true);
    });
  });

  describe('email', () => {
    it('rejects a malformed initial address in both modes', () => {
      [spForm.email('bad'), spForm.email('bad', { debounce: 100 })].forEach(
        (email) => {
          expect(email.isValid()).toBe(false);
          expect(email.validate()).toBe(false);
          expect(email.errors().length).toBe(1);
          expect(spFormGroup({ email }).submit()).toBeNull();
        },
      );
    });

    it('accepts a valid initial address in both modes', () => {
      expect(spForm.email('a@b.com').isValid()).toBe(true);
      const debounced = spForm.email('a@b.com', { debounce: 100 });
      expect(debounced.isValid()).toBe(true);
      expect(debounced.errors()).toEqual([]);
    });

    it('treats an empty debounced field as invalid', () => {
      expect(spForm.email('', { debounce: 100 }).isValid()).toBe(false);
    });

    it('is invalid after malformed text replaces a valid address', fakeAsync(() => {
      const email = spForm.email('a@b.com', { debounce: 100 });
      const form = spFormGroup({ email });
      email.setValue('a@b');
      tick(100);

      expect(email.isValid()).toBe(false);
      expect(form.submit()).toBeNull();

      email.setValue('c@d.com');
      tick(100);
      expect(email.isValid()).toBe(true);
      expect(form.submit()).toEqual({ email: 'c@d.com' });
    }));

    it('does not bring an earlier address back after reset', fakeAsync(() => {
      const email = spForm.email('', { debounce: 100 });
      email.setValue('a@b.com');
      tick(100);
      email.reset();
      email.setValue('bad');
      tick(100);
      expect(email.value).toBe('');
      expect(email.isValid()).toBe(false);
    }));

    it('can be cleared while debounced', fakeAsync(() => {
      const email = spForm.email('a@b.com', { debounce: 100 });
      email.setValue('');
      tick(100);
      expect(email.value).toBe('');
      expect(email.isValid()).toBe(false);
    }));

    it('resets to a malformed initial address', fakeAsync(() => {
      const direct = spForm.email('bad');
      direct.setValue('a@b.com');
      direct.reset();
      expect(direct.value).toBe('bad');
      expect(direct.isValid()).toBe(false);

      const debounced = spForm.email('bad', { debounce: 100 });
      debounced.setValue('a@b.com');
      tick(100);
      debounced.reset();
      expect(debounced.value).toBe('bad');
      expect(debounced.isValid()).toBe(false);
    }));
  });
});
