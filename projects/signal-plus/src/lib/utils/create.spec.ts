import { fakeAsync, tick } from '@angular/core/testing';
import { SignalPlus } from '../models';
import { sp, spCounter, spForm, spToggle, createSimple } from './create';
import { _setServerModeForTesting } from './platform';

describe('Signal Creation Utils', () => {
  let originalLocalStorage: Storage;
  let mockStorage: Record<string, string> = {};

  beforeEach(() => {
    originalLocalStorage = window.localStorage;
    mockStorage = {};
    const mockLocalStorage = {
      getItem: (key: string) => (key in mockStorage ? mockStorage[key] : null),
      setItem: (key: string, value: string) => {
        mockStorage[key] = value;
      },
      clear: () => {
        mockStorage = {};
      },
      removeItem: (key: string) => {
        delete mockStorage[key];
      },
      length: 0,
      key: (index: number) => Object.keys(mockStorage)[index],
    };
    Object.defineProperty(window, 'localStorage', { value: mockLocalStorage });
  });

  afterEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: originalLocalStorage,
    });
    mockStorage = {};
  });

  describe('sp function', () => {
    it('should create basic signal', () => {
      const signal: SignalPlus<number> = sp(0).build();
      expect(signal.value).toEqual(0);
    });

    it('should support validation', () => {
      const signal: SignalPlus<number> = sp(0)
        .validate((n: number) => n >= 0)
        .build();
      expect(() => signal.setValue(-1)).toThrow();
      expect(signal.value).toEqual(0);
    });

    it('should support persistence', fakeAsync(() => {
      const signal: SignalPlus<string> = sp('test').persist('test-key').build();
      signal.setValue('updated');
      tick();
      expect(localStorage.getItem('test-key')).toBe('"updated"');
    }));

    it('should support history', () => {
      const signal: SignalPlus<number> = sp(0).withHistory(true).build();
      signal.setValue(1);
      signal.setValue(2);
      signal.undo();
      expect(signal.value).toBe(1);
    });

    it('should support multiple features', fakeAsync(() => {
      const signal: SignalPlus<number> = sp(0)
        .validate((n: number) => n >= 0)
        .persist('test-multi')
        .withHistory(true)
        .build();
      signal.setValue(1);
      signal.setValue(2);
      tick();
      expect(signal.value).toEqual(2);
      expect(signal.isValid()).toBe(true);
      const storedData = JSON.parse(localStorage.getItem('test-multi')!);
      expect(storedData.value).toEqual(2);
      expect(signal.history().length).toEqual(3);
      expect(signal.history()).toContain(0);
      expect(signal.history()).toContain(1);
      expect(signal.history()).toContain(2);
    }));
  });

  describe('spCounter', () => {
    it('should create counter with validation', () => {
      const counter: SignalPlus<number> = spCounter(0, { min: 0, max: 10 });
      counter.setValue(5);
      expect(counter.value).toBe(5);
      expect(() => counter.setValue(-1)).toThrow();
      expect(() => counter.setValue(11)).toThrow();
    });

    it('should support history', () => {
      const counter: SignalPlus<number> = spCounter(0);
      counter.setValue(1);
      counter.setValue(2);
      counter.undo();
      expect(counter.value).toBe(1);
    });

    it('should handle undefined min/max options', () => {
      const counter: SignalPlus<number> = spCounter(0);
      counter.setValue(-100);
      expect(counter.value).toBe(-100);
      counter.setValue(100);
      expect(counter.value).toBe(100);
    });

    it('should handle only min option', () => {
      const counter: SignalPlus<number> = spCounter(0, { min: 0 });
      expect(() => counter.setValue(-1)).toThrow();
      counter.setValue(100);
      expect(counter.value).toBe(100);
    });

    it('should handle only max option', () => {
      const counter: SignalPlus<number> = spCounter(0, { max: 10 });
      counter.setValue(-100);
      expect(counter.value).toBe(-100);
      expect(() => counter.setValue(11)).toThrow();
    });

    it('should throw RangeError for invalid min > max combinations', () => {
      expect(() => spCounter(0, { min: 10, max: 0 })).toThrowError(RangeError);
      expect(() => spCounter(0, { min: 10, max: 0 })).toThrowError(
        /min \(10\) cannot be greater than max \(0\)/,
      );
    });
  });

  describe('spToggle', () => {
    it('should create toggle with persistence', fakeAsync(() => {
      const toggle: SignalPlus<boolean> = spToggle(false, 'test-toggle');
      expect(toggle.value).toBe(false);
      toggle.setValue(true);
      tick();
      expect(JSON.parse(localStorage.getItem('test-toggle') || 'null')).toBe(
        true,
      );
      expect(toggle.value).toBe(true);
    }));

    it('should support history', () => {
      const toggle: SignalPlus<boolean> = spToggle(false);
      toggle.setValue(true);
      toggle.setValue(false);
      toggle.undo();
      expect(toggle.value).toBe(true);
    });

    it('should handle localStorage errors', fakeAsync(() => {
      Object.defineProperty(window, 'localStorage', {
        value: {
          setItem: () => {
            throw new Error('Storage error');
          },
          getItem: originalLocalStorage.getItem.bind(originalLocalStorage),
          clear: originalLocalStorage.clear.bind(originalLocalStorage),
        },
      });
      const toggle: SignalPlus<boolean> = spToggle(false, 'test-toggle');
      expect(() => {
        toggle.setValue(true);
        tick();
      }).not.toThrow();
      expect(toggle.value).toBe(true);
    }));

    it('should handle undefined initial value', () => {
      const toggle: SignalPlus<boolean> = spToggle();
      expect(toggle.value).toBe(false);
    });

    it('should work without persistence key', () => {
      const toggle: SignalPlus<boolean> = spToggle(true);
      toggle.setValue(false);
      expect(toggle.value).toBe(false);
      expect(localStorage.getItem('toggle')).toBeNull();
    });

    it('should persist through the builder storage format', fakeAsync(() => {
      const toggle: SignalPlus<boolean> = spToggle(false, 'test-toggle');
      expect(JSON.parse(localStorage.getItem('test-toggle') || 'null')).toBe(
        false,
      );
      toggle.setValue(true);
      tick();
      expect(JSON.parse(localStorage.getItem('test-toggle') || 'null')).toBe(
        true,
      );
    }));

    it('should seed storage only when the key holds nothing', () => {
      localStorage.setItem('test-toggle-seed', JSON.stringify(true));
      const toggle: SignalPlus<boolean> = spToggle(false, 'test-toggle-seed');
      expect(toggle.value).toBe(true);
      expect(
        JSON.parse(localStorage.getItem('test-toggle-seed') || 'null'),
      ).toBe(true);
    });

    it('should restore the persisted value on reconstruction', fakeAsync(() => {
      const first: SignalPlus<boolean> = spToggle(false, 'test-toggle-reload');
      expect(first.value).toBe(false);
      first.setValue(true);
      tick();

      const second: SignalPlus<boolean> = spToggle(false, 'test-toggle-reload');
      expect(second.value).toBe(true);
      expect(
        JSON.parse(localStorage.getItem('test-toggle-reload') || 'null'),
      ).toBe(true);
    }));

    it('should keep the persisted value across writes made through update', fakeAsync(() => {
      const first: SignalPlus<boolean> = spToggle(false, 'test-toggle-update');
      first.update((current) => !current);
      tick();
      expect(spToggle(false, 'test-toggle-update').value).toBe(true);
    }));

    it('should fall back to the initial value for a malformed payload', () => {
      localStorage.setItem('test-toggle-bad', 'invalid json{');
      const toggle: SignalPlus<boolean> = spToggle(true, 'test-toggle-bad');
      expect(toggle.value).toBe(true);
      expect(localStorage.getItem('test-toggle-bad')).toBe('invalid json{');
    });

    it('should reseed a key holding an empty string', () => {
      localStorage.setItem('test-toggle-empty', '');
      const toggle: SignalPlus<boolean> = spToggle(true, 'test-toggle-empty');
      expect(toggle.value).toBe(true);
      expect(
        JSON.parse(localStorage.getItem('test-toggle-empty') || 'null'),
      ).toBe(true);
    });

    it('should not touch storage on the server', () => {
      _setServerModeForTesting(true);
      try {
        const toggle: SignalPlus<boolean> = spToggle(true, 'test-toggle-ssr');
        expect(toggle.value).toBe(true);
        expect(mockStorage['test-toggle-ssr']).toBeUndefined();
      } finally {
        _setServerModeForTesting(false);
      }
    });

    it('should ignore a stored value on the server', () => {
      localStorage.setItem('test-toggle-ssr-read', JSON.stringify(true));
      _setServerModeForTesting(true);
      try {
        const toggle: SignalPlus<boolean> = spToggle(
          false,
          'test-toggle-ssr-read',
        );
        expect(toggle.value).toBe(false);
        expect(
          JSON.parse(localStorage.getItem('test-toggle-ssr-read') || 'null'),
        ).toBe(true);
      } finally {
        _setServerModeForTesting(false);
      }
    });

    it('should handle persistence error recovery', fakeAsync(() => {
      const key = 'recovery-test';
      localStorage.setItem(key, JSON.stringify({ value: 1 }));
      localStorage.setItem(key, 'invalid json{');
      const signal: SignalPlus<number> = sp(0).persist(key).build();
      expect(signal.value).toBe(0);
      signal.setValue(2);
      tick();
      expect(signal.value).toBe(2);
      const storedValue = JSON.parse(localStorage.getItem(key) || '0');
      expect(storedValue).toBe(2);
    }));
  });

  describe('createSimple', () => {
    it('should create toggle signal with boolean value', () => {
      const toggle: SignalPlus<boolean> = createSimple(true);
      expect(toggle.value).toBe(true);
      toggle.setValue(false);
      expect(toggle.value).toBe(false);
    });

    it('should create toggle signal with boolean false', () => {
      const toggle: SignalPlus<boolean> = createSimple(false);
      expect(toggle.value).toBe(false);
      toggle.setValue(true);
      expect(toggle.value).toBe(true);
    });

    it('should support persistence with key', fakeAsync(() => {
      const toggle: SignalPlus<boolean> = createSimple(
        false,
        'test-create-simple',
      );
      expect(toggle.value).toBe(false);
      toggle.setValue(true);
      tick();
      expect(
        JSON.parse(localStorage.getItem('test-create-simple') || 'null'),
      ).toBe(true);
      expect(toggle.value).toBe(true);
    }));

    it('should throw TypeError for non-boolean string', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple('not a boolean' as any)).toThrowError(
        TypeError,
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple('not a boolean' as any)).toThrowError(
        /createSimple: initial value must be boolean, got string/,
      );
    });

    it('should throw TypeError for non-boolean number', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple(0 as any)).toThrowError(TypeError);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple(0 as any)).toThrowError(
        /createSimple: initial value must be boolean, got number/,
      );
    });

    it('should throw TypeError for null', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple(null as any)).toThrowError(TypeError);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple(null as any)).toThrowError(
        /createSimple: initial value must be boolean, got object/,
      );
    });

    it('should throw TypeError for undefined', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple(undefined as any)).toThrowError(TypeError);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple(undefined as any)).toThrowError(
        /createSimple: initial value must be boolean, got undefined/,
      );
    });

    it('should throw TypeError for array', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple([] as any)).toThrowError(TypeError);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple([] as any)).toThrowError(
        /createSimple: initial value must be boolean, got object/,
      );
    });

    it('should throw TypeError for object', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple({} as any)).toThrowError(TypeError);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => createSimple({} as any)).toThrowError(
        /createSimple: initial value must be boolean, got object/,
      );
    });

    it('should work without persistence key', () => {
      const toggle: SignalPlus<boolean> = createSimple(true);
      toggle.setValue(false);
      expect(toggle.value).toBe(false);
      expect(localStorage.getItem('test-create-simple')).toBeNull();
    });

    it('should support history like spToggle', () => {
      const toggle: SignalPlus<boolean> = createSimple(false);
      toggle.setValue(true);
      toggle.setValue(false);
      toggle.undo();
      expect(toggle.value).toBe(true);
    });
  });

  describe('spForm', () => {
    describe('text input', () => {
      it('should create text input with defaults', () => {
        const form: SignalPlus<string> = spForm.text();
        expect(form.value).toBe('');
        expect(form.isValid()).toBe(true);
      });

      it('should create text input with validation', () => {
        const form: SignalPlus<string> = spForm.text('', {
          minLength: 3,
          maxLength: 10,
        });
        expect(() => form.setValue('ab')).toThrow();
        expect(form.isValid()).toBe(false);
        expect(() => form.setValue('valid')).not.toThrow();
        expect(form.isValid()).toBe(true);
        expect(() => form.setValue('toolongvalue')).toThrow();
        expect(form.isValid()).toBe(true);
      });

      it('should support debounce', fakeAsync(() => {
        const form: SignalPlus<string> = spForm.text('', { debounce: 100 });
        let lastValue = '';
        form.subscribe((value) => (lastValue = value));
        form.setValue('test');
        expect(lastValue).toBe('');
        tick(100);
        expect(lastValue).toBe('test');
      }));

      it('should handle empty string validation', () => {
        const form: SignalPlus<string> = spForm.text('', { minLength: 1 });
        expect(form.isValid()).toBe(false);
      });

      it('should handle null/undefined input transformation', () => {
        const form: SignalPlus<string> = spForm.text();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        form.setValue(null as any);
        expect(form.value).toBe('');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        form.setValue(undefined as any);
        expect(form.value).toBe('');
      });

      it('should handle only minLength', () => {
        const form: SignalPlus<string> = spForm.text('', { minLength: 3 });
        expect(() => form.setValue('ab')).toThrow();
        expect(() => form.setValue('abc')).not.toThrow();
        expect(() => form.setValue('very long value')).not.toThrow();
      });

      it('should handle only maxLength', () => {
        const form: SignalPlus<string> = spForm.text('', { maxLength: 5 });
        expect(() => form.setValue('')).not.toThrow();
        expect(() => form.setValue('valid')).not.toThrow();
        expect(() => form.setValue('too long')).toThrow();
      });

      it('should throw RangeError for invalid minLength > maxLength combinations', () => {
        expect(() =>
          spForm.text('', { minLength: 10, maxLength: 5 }),
        ).toThrowError(RangeError);
        expect(() =>
          spForm.text('', { minLength: 10, maxLength: 5 }),
        ).toThrowError(
          /minLength \(10\) cannot be greater than maxLength \(5\)/,
        );
      });

      it('should throw RangeError for negative debounce values', () => {
        expect(() => spForm.text('', { debounce: -100 })).toThrowError(
          RangeError,
        );
        expect(() => spForm.text('', { debounce: -100 })).toThrowError(
          /debounce \(-100\) cannot be negative/,
        );
      });
    });

    describe('email input', () => {
      it('should create email input with defaults', () => {
        const form: SignalPlus<string> = spForm.email();
        expect(form.value).toBe('');
        expect(form.isValid()).toBe(false);
      });

      it('should validate email format', () => {
        const form: SignalPlus<string> = spForm.email();
        expect(form.isValid()).toBe(false);
        expect(() => form.setValue('invalid')).toThrow();
        expect(form.isValid()).toBe(false);
        expect(() => form.setValue('test@example.com')).not.toThrow();
        expect(form.isValid()).toBe(true);
      });

      it('should support custom debounce', fakeAsync(() => {
        const form: SignalPlus<string> = spForm.email('', { debounce: 200 });
        let lastValue = '';
        form.subscribe((value) => (lastValue = value));
        form.setValue('test@example.com');
        tick(100);
        expect(lastValue).toBe('');
        tick(100);
        expect(lastValue).toBe('test@example.com');
      }));

      it('should validate complex email formats', () => {
        const form: SignalPlus<string> = spForm.email();
        expect(() => form.setValue('user+tag@sub.example.com')).not.toThrow();
        expect(() => form.setValue('user.name@example.co.uk')).not.toThrow();
        expect(() => form.setValue('user123@example.com')).not.toThrow();
        expect(() => form.setValue('user@.com')).toThrow();
        expect(() => form.setValue('user@com')).toThrow();
        expect(() => form.setValue('@example.com')).toThrow();
        expect(() => form.setValue('user@example')).toThrow();
      });

      it('should handle null/undefined input transformation', () => {
        const form: SignalPlus<string> = spForm.email();
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          form.setValue(null as any);
        } catch {
          // Expected error - testing validation
        }
        expect(form.value).toBe('');
        expect(form.isValid()).toBe(false);
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          form.setValue(undefined as any);
        } catch {
          // Expected error - testing validation
        }
        expect(form.value).toBe('');
        expect(form.isValid()).toBe(false);
      });

      it('should handle debounce error scenarios', fakeAsync(() => {
        let lastValue = '';
        let valueChangeCount = 0;
        const form: SignalPlus<string> = spForm.email('', { debounce: 100 });
        form.subscribe((value) => {
          lastValue = value;
          valueChangeCount++;
        });
        form.setValue('invalid');
        tick(100);
        expect(lastValue).toBe('');
        expect(valueChangeCount).toBe(2);
      }));

      it('should handle email validation with empty string in non-debounced mode', () => {
        const form: SignalPlus<string> = spForm.email();
        expect(() => form.setValue('')).toThrow();
        expect(form.value).toBe('');
        expect(form.isValid()).toBe(false);
        expect(() => form.setValue('test@example.com')).not.toThrow();
        expect(form.value).toBe('test@example.com');
        expect(form.isValid()).toBe(true);
      });

      it('should throw RangeError for negative debounce values', () => {
        expect(() => spForm.email('', { debounce: -200 })).toThrowError(
          RangeError,
        );
        expect(() => spForm.email('', { debounce: -200 })).toThrowError(
          /debounce \(-200\) cannot be negative/,
        );
      });
    });

    describe('number input', () => {
      it('should create number input with defaults', () => {
        const form: SignalPlus<number | null> = spForm.number();
        expect(form.value).toBe(0);
        expect(form.isValid()).toBe(true);
      });
      it('should validate number range', () => {
        const form: SignalPlus<number | null> = spForm.number({
          min: 0,
          max: 10,
        });
        form.setValue(-1);
        expect(form.value).toBe(0);
        expect(form.isValid()).toBe(true);
        form.setValue(11);
        expect(form.value).toBe(10);
        expect(form.isValid()).toBe(true);
      });

      it('should round numbers', () => {
        const form: SignalPlus<number | null> = spForm.number();
        form.setValue(5.7);
        expect(form.value).toBe(6);
        form.setValue(5.2);
        expect(form.value).toBe(5);
      });

      it('should support debounce', fakeAsync(() => {
        const form: SignalPlus<number | null> = spForm.number();
        let lastValue: number | null = 0;
        form.subscribe((value) => (lastValue = value));
        form.setValue(42);
        expect(lastValue).toBe(42);
      }));

      it('should start from the initial value when debounced', () => {
        const age = spForm.number({
          initial: 18,
          min: 0,
          max: 120,
          debounce: 200,
        });
        expect(age.value).toBe(18);
        expect(age.initialValue).toBe(18);
        expect(age.isDirty()).toBe(false);
      });

      it('should clamp the initial value when debounced', () => {
        expect(
          spForm.number({ initial: 200, max: 120, debounce: 200 }).value,
        ).toBe(120);
        expect(
          spForm.number({ initial: 0, min: -5, debounce: 200 }).value,
        ).toBe(0);
      });

      it('should stay empty when debounced without an initial value', () => {
        expect(spForm.number({ min: 5, debounce: 200 }).value).toBeNull();
      });

      it('should handle null in debounced version', fakeAsync(() => {
        const form: SignalPlus<number | null> = spForm.number({
          debounce: 100,
        });
        let lastValue: number | null = null;
        form.subscribe((value) => (lastValue = value));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        form.setValue(null as any);
        expect(lastValue).toBeNull();
        tick(100);
        expect(lastValue).toBeNull();
      }));

      it('should handle undefined values', () => {
        const form: SignalPlus<number | null> = spForm.number();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        form.setValue(undefined as any);
        expect(form.value).toBe(0);
      });

      it('should handle only min option', () => {
        const form: SignalPlus<number | null> = spForm.number({ min: 0 });
        form.setValue(-1);
        expect(form.value).toBe(0);
        form.setValue(100);
        expect(form.value).toBe(100);
      });

      it('should handle only max option', () => {
        const form: SignalPlus<number | null> = spForm.number({ max: 10 });
        form.setValue(-100);
        expect(form.value).toBe(-100);
        form.setValue(20);
        expect(form.value).toBe(10);
      });

      it('should throw RangeError for invalid min > max combinations', () => {
        expect(() => spForm.number({ min: 10, max: 0 })).toThrowError(
          RangeError,
        );
        expect(() => spForm.number({ min: 10, max: 0 })).toThrowError(
          /min \(10\) cannot be greater than max \(0\)/,
        );
      });

      it('should throw RangeError for negative debounce values', () => {
        expect(() => spForm.number({ debounce: -300 })).toThrowError(
          RangeError,
        );
        expect(() => spForm.number({ debounce: -300 })).toThrowError(
          /debounce \(-300\) cannot be negative/,
        );
      });

      it('should handle transform edge cases', () => {
        const form: SignalPlus<number | null> = spForm.number();
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          form.setValue('abc' as any);
        } catch {
          // Expected error - testing type conversion
        }
        expect(form.value).toBe(0);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        form.setValue(true as any);
        expect(form.value).toBe(1);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        form.setValue(false as any);
        expect(form.value).toBe(0);
      });
    });
  });
  describe('error handling', () => {
    it('should handle localStorage errors', fakeAsync(() => {
      Object.defineProperty(window, 'localStorage', {
        value: {
          setItem: () => {
            throw new Error('Storage error');
          },
          getItem: originalLocalStorage.getItem.bind(originalLocalStorage),
          clear: originalLocalStorage.clear.bind(originalLocalStorage),
        },
      });
      const signal: SignalPlus<number> = sp(0).persist('test-key').build();
      expect(() => {
        signal.setValue(1);
        tick();
      }).not.toThrow();
      expect(signal.value).toBe(1);
    }));

    it('should handle validation error propagation', () => {
      const errorHandler: jasmine.Spy = jasmine.createSpy('errorHandler');
      const signal: SignalPlus<number> = sp(0)
        .validate((x) => {
          if (x < 0) throw new Error('Custom validation error');
          return true;
        })
        .onError(errorHandler)
        .build();
      try {
        signal.setValue(-1);
        fail('Should have thrown');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } catch (error: any) {
        expect(error.message).toBe('Custom validation error');
        expect(errorHandler).toHaveBeenCalled();
        expect(signal.value).toBe(0);
      }
    });

    it('should handle transform error handling', () => {
      const errorHandler: jasmine.Spy = jasmine.createSpy('errorHandler');
      const signal: SignalPlus<number> = sp(0)
        .transform((x) => {
          if (x < 0) throw new Error('Transform error');
          return x * 2;
        })
        .onError(errorHandler)
        .build();
      try {
        signal.setValue(-1);
        fail('Should have thrown');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } catch (error: any) {
        expect(error.message).toBe('Transform error');
        expect(errorHandler).toHaveBeenCalled();
        expect(signal.value).toBe(0);
      }
    });

    it('should handle debounce error scenarios', fakeAsync(() => {
      let lastValue = '';
      let valueChangeCount = 0;
      const form: SignalPlus<string> = spForm.email('', { debounce: 100 });
      form.subscribe((value) => {
        lastValue = value;
        valueChangeCount++;
      });
      form.setValue('invalid');
      tick(100);
      expect(lastValue).toBe('');
      // Count is 2: one for initial subscription call, one after debounce completes
      // (even though validation fails, the debounced processing still notifies)
      expect(valueChangeCount).toBe(2);
    }));

    it('should handle persistence error recovery', fakeAsync(() => {
      const key = 'recovery-test';
      localStorage.setItem(key, JSON.stringify({ value: 1 }));
      localStorage.setItem(key, 'invalid json{');
      const signal: SignalPlus<number> = sp(0).persist(key).build();
      expect(signal.value).toBe(0);
      signal.setValue(2);
      tick();
      expect(signal.value).toBe(2);
      const storedValue = JSON.parse(localStorage.getItem(key) || '0');
      expect(storedValue).toBe(2);
    }));
  });

  describe('edge cases', () => {
    it('should handle circular references', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const circular: any = { value: 1 };
      circular.self = circular;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const signal: SignalPlus<any> = sp({ value: 0 })
        .persist('circular-test')
        .build();
      // Circular references are now handled gracefully - they don't throw
      // The serialization helper detects circular refs and stores them with placeholders
      expect(() => signal.setValue(circular)).not.toThrow();
      // The signal value should be updated to the circular object
      expect(signal.value.value).toBe(1);
      expect(signal.value.self).toBeDefined();
      // Clean up
      localStorage.removeItem('circular-test');
    });

    it('should handle undefined/null initial values', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => sp(undefined as any)).toThrow();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => sp(null as any)).not.toThrow();
    });

    it('should validate all option combinations at creation time', () => {
      // These should all throw RangeError at creation time
      expect(() =>
        spForm.text('', { minLength: 10, maxLength: 5 }),
      ).toThrowError(RangeError);
      expect(() => spForm.text('', { debounce: -100 })).toThrowError(
        RangeError,
      );
      expect(() => spForm.email('', { debounce: -200 })).toThrowError(
        RangeError,
      );
      expect(() => spForm.number({ min: 10, max: 0 })).toThrowError(RangeError);
      expect(() => spForm.number({ debounce: -300 })).toThrowError(RangeError);
      expect(() => spCounter(0, { min: 5, max: 2 })).toThrowError(RangeError);
    });

    it('should handle memory cleanup', () => {
      const signal: SignalPlus<number> = sp(0).build();
      const subscriptions: (() => void)[] = [];
      for (let i = 0; i < 10; i++) {
        // eslint-disable-next-line @typescript-eslint/no-empty-function
        subscriptions.push(signal.subscribe(() => {}));
      }
      subscriptions.forEach((cleanup) => cleanup());
      signal.setValue(1);
      expect(signal.value).toBe(1);
    });

    it('should handle subscription cleanup', () => {
      const signal: SignalPlus<number> = sp(0).build();
      const values: number[] = [];
      const cleanup: () => void = signal.subscribe((value) =>
        values.push(value),
      );
      cleanup();
      signal.setValue(1);
      expect(values).toEqual([0]);
    });
  });
});
