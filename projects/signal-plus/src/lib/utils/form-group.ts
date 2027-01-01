import { computed, signal, untracked, WritableSignal } from '@angular/core';
import {
  FormGroupConfig,
  FormGroupOptions,
  SignalFormGroup,
} from '../models/form-group.model';
import { SignalPlus } from '../models/signal-plus.model';
import {
  isBrowser,
  safeLocalStorageGet,
  safeLocalStorageSet,
} from './platform';
import { _pendingInDueOrder } from './transactions';
import { isEqual } from './values';

function isFormGroup(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): control is SignalFormGroup<any> {
  if (!control || typeof control !== 'object') {
    return false;
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c = control as any;
  if ('writable' in c || 'signal' in c) {
    return false;
  }
  return (
    'value' in c &&
    typeof c.value === 'function' &&
    'setValue' in c &&
    typeof c.setValue === 'function' &&
    'getControl' in c &&
    typeof c.getControl === 'function'
  );
}

function getControlValue(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
): unknown {
  if (isFormGroup(control)) {
    return control.value();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (control as SignalPlus<any>).value;
}

function getControlErrors(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
): string[] {
  if (isFormGroup(control)) {
    const errors = control.errors();
    return Object.values(errors).flat();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const signalControl = control as SignalPlus<any>;
  if (!signalControl.isValid || signalControl.isValid()) {
    return [];
  }
  const messages = signalControl.errors?.() ?? [];
  return messages.length > 0 ? [...messages] : ['Invalid'];
}

function isControlValid(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
): boolean {
  if (isFormGroup(control)) {
    return control.isValid();
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (control as SignalPlus<any>).isValid();
}

const valueAppliers = new WeakMap<object, (value: unknown) => void>();

type ControlFlags = WeakMap<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  SignalPlus<any> | SignalFormGroup<any>,
  WritableSignal<boolean>
>;

const dirtyState: ControlFlags = new WeakMap();
const touchedState: ControlFlags = new WeakMap();

function flagOf(
  flags: ControlFlags,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
): WritableSignal<boolean> {
  const flag = flags.get(control) ?? signal(false);
  flags.set(control, flag);
  return flag;
}

function markControlTouched(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
  touched: boolean,
): void {
  if (!isFormGroup(control)) {
    flagOf(touchedState, control).set(touched);
  } else if (touched) {
    control.markAsTouched();
  } else {
    control.markAsUntouched();
  }
}

function markControlDirty(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
  dirty: boolean,
): void {
  if (!isFormGroup(control)) {
    flagOf(dirtyState, control).set(dirty);
  } else if (dirty) {
    control.markAsDirty();
  } else {
    control.markAsPristine();
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function setControlValue<T extends Record<string, any>>(
  control: SignalPlus<T> | SignalFormGroup<T>,
  value: T | Partial<T>,
): void {
  if (isFormGroup(control)) {
    const applyValues = valueAppliers.get(control);
    if (applyValues) {
      applyValues(value);
    } else {
      control.patchValue(value as Partial<T>);
    }
  } else {
    (control as SignalPlus<T>).setValue(value as T);
  }
}

function getLeafControls(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): SignalPlus<any>[] {
  if (!isFormGroup(control)) {
    return [control];
  }
  return Object.keys(control.value()).flatMap((key) =>
    getLeafControls(control.getControl(key)),
  );
}

function assertPendingInput(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  controls: SignalPlus<any>[],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  changed: SignalPlus<any>[],
): void {
  const staged: (() => void)[] = [];
  let rejection: (() => never) | undefined;

  for (const { control, input } of _pendingInDueOrder(controls)) {
    try {
      staged.push(input.stage());
    } catch (error) {
      if (changed.includes(control)) {
        rejection = () => {
          input.reportRejection(error as Error);
          throw error;
        };
        break;
      }
    }
  }
  staged.reverse().forEach((unstage) => unstage());
  rejection?.();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function changeTogether(controls: SignalPlus<any>[], change: () => void): void {
  const snapshots = controls.map((control) =>
    control._getTransactionSnapshot?.(),
  );
  try {
    change();
  } catch (error) {
    controls.forEach((control, index) => {
      const before = snapshots[index];
      const after = control._getTransactionSnapshot?.();
      if (!before || !after) {
        return;
      }
      const isChanged = !Object.is(before.value, after.value);
      if (isChanged || !isEqual(before.pendingInput, after.pendingInput)) {
        control._restoreTransactionSnapshot?.(before, isChanged);
      }
    });
    throw error;
  }
}

function restoreControl(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
  stored: unknown,
): void {
  if (isFormGroup(control)) {
    if (stored !== null && typeof stored === 'object') {
      const storedFields = stored as Record<string, unknown>;
      Object.keys(control.value()).forEach((key) =>
        restoreControl(control.getControl(key), storedFields[key]),
      );
    }
    return;
  }

  if (stored === undefined) {
    return;
  }

  try {
    control.setValue(stored);
    control._flushPendingOperations?.();
  } catch {
    control._clearPendingOperations?.();
  }
}

function resetControl(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  control: SignalPlus<any> | SignalFormGroup<any>,
): void {
  if (isFormGroup(control)) {
    control.reset();
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const signalControl = control as SignalPlus<any>;
    if (signalControl.reset) {
      signalControl.reset();
    } else if (signalControl.initialValue !== undefined) {
      signalControl.setValue(signalControl.initialValue);
    }
  }
  markControlTouched(control, false);
  markControlDirty(control, false);
}

/**
 * Creates a form group that manages multiple form controls together
 *
 * @param config - Object mapping field names to controls (signals or nested form groups)
 * @param options - Optional configuration (persistence, validators)
 * @returns A SignalFormGroup instance with aggregated state and methods
 *
 * @example
 * ```typescript
 * const loginForm = spFormGroup({
 *   email: spForm.email(''),
 *   password: spForm.text('', { minLength: 8 })
 * });
 *
 * loginForm.isValid(); // false if password < 8 chars
 * loginForm.value(); // { email: '', password: '' }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function spFormGroup<T extends Record<string, any>>(
  config: FormGroupConfig<T>,
  options?: FormGroupOptions,
): SignalFormGroup<T> {
  const controls = config;
  const controlKeys = Object.keys(controls) as (keyof T)[];

  const initialValues = {} as T;
  controlKeys.forEach((key) => {
    initialValues[key] = getControlValue(
      controls[key as keyof FormGroupConfig<T>],
    ) as T[keyof T];
  });

  const pristineValues = signal<T>({ ...initialValues });

  const persistedData = options?.persistKey
    ? safeLocalStorageGet(options.persistKey)
    : null;
  if (persistedData) {
    try {
      const parsed = JSON.parse(persistedData);
      controlKeys.forEach((key) => {
        restoreControl(controls[key as keyof FormGroupConfig<T>], parsed[key]);
      });
    } catch {
      // Ignore parsing errors for persisted data
    }
  }

  const value = computed(() => {
    const result = {} as T;
    controlKeys.forEach((key) => {
      const control = controls[key as keyof FormGroupConfig<T>];
      result[key] = isFormGroup(control)
        ? control.value()
        : // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (control as SignalPlus<any>).value;
    });
    return result;
  });

  const isValid = computed(() => {
    const allControlsValid = controlKeys.every((key) =>
      isControlValid(controls[key as keyof FormGroupConfig<T>]),
    );
    if (!allControlsValid) {
      return false;
    }

    if (options?.validators && options.validators.length > 0) {
      const currentValue = value();
      return options.validators.every((validator) => {
        const result = validator(currentValue);
        return result === true || result === '';
      });
    }

    return true;
  });

  const isDirty = computed(() => {
    const currentValue = value();
    const pristine = pristineValues();

    return controlKeys.some((key) => {
      const control = controls[key as keyof FormGroupConfig<T>];

      if (isFormGroup(control)) {
        return control.isDirty();
      }

      return (
        flagOf(dirtyState, control)() ||
        !isEqual(currentValue[key], pristine[key])
      );
    });
  });

  const isTouched = computed(() => {
    return controlKeys.some((key) => {
      const control = controls[key as keyof FormGroupConfig<T>];
      if (isFormGroup(control)) {
        return control.isTouched();
      }
      return flagOf(touchedState, control)();
    });
  });

  const errors = computed(() => {
    const result: Record<string, string[]> = {};

    controlKeys.forEach((key) => {
      const controlErrors = getControlErrors(
        controls[key as keyof FormGroupConfig<T>],
      );
      if (controlErrors.length > 0) {
        result[String(key)] = controlErrors;
      }
    });

    if (options?.validators && options.validators.length > 0) {
      const currentValue = value();
      options.validators.forEach((validator) => {
        const validatorResult = validator(currentValue);
        if (validatorResult !== true && validatorResult !== '') {
          const errorMessage =
            typeof validatorResult === 'string'
              ? validatorResult
              : 'Validation failed';
          if (!result['_group']) {
            result['_group'] = [];
          }
          result['_group'].push(errorMessage);
        }
      });
    }

    return result;
  });

  const persistKey = options?.persistKey;
  let isPersistencePaused = false;

  function persistValue(): void {
    if (persistKey && isBrowser() && !isPersistencePaused) {
      safeLocalStorageSet(persistKey, JSON.stringify(untracked(value)));
    }
  }

  function persistOnce(change: () => void): void {
    isPersistencePaused = true;
    try {
      change();
    } finally {
      isPersistencePaused = false;
      persistValue();
    }
  }

  function trackPristineValues(): void {
    pristineValues.set({ ...untracked(value) });
  }

  if (persistKey && isBrowser()) {
    isPersistencePaused = true;
    controlKeys
      .flatMap((key) =>
        getLeafControls(controls[key as keyof FormGroupConfig<T>]),
      )
      .forEach((control) => control.subscribe?.(persistValue));
    isPersistencePaused = false;
  }

  function getLeaves(keys: (keyof T)[]): ReturnType<typeof getLeafControls> {
    return keys.flatMap((key) =>
      getLeafControls(controls[key as keyof FormGroupConfig<T>]),
    );
  }

  function applyValues(newValue: Partial<T>, isOutermost: boolean): void {
    const changedKeys = controlKeys.filter(
      (key) => newValue[key] !== undefined,
    );
    const changed = getLeaves(changedKeys);
    persistOnce(() =>
      changeTogether(changed, () => {
        changedKeys.forEach((key) =>
          setControlValue(
            controls[key as keyof FormGroupConfig<T>],
            newValue[key]!,
          ),
        );
        if (isOutermost) {
          assertPendingInput(getLeaves(controlKeys), changed);
        }
      }),
    );
  }

  function setValue(newValue: Partial<T>): void {
    applyValues(newValue, true);
  }

  function patchValue(newValue: Partial<T>): void {
    setValue(newValue);
  }

  function reset(): void {
    persistOnce(() =>
      controlKeys.forEach((key) => {
        resetControl(controls[key as keyof FormGroupConfig<T>]);
      }),
    );
    trackPristineValues();
  }

  function markAsTouched(): void {
    controlKeys.forEach((key) => {
      markControlTouched(controls[key as keyof FormGroupConfig<T>], true);
    });
  }

  function markAsUntouched(): void {
    controlKeys.forEach((key) => {
      markControlTouched(controls[key as keyof FormGroupConfig<T>], false);
    });
  }

  function markAsDirty(): void {
    controlKeys.forEach((key) => {
      markControlDirty(controls[key as keyof FormGroupConfig<T>], true);
    });
  }

  function markAsPristine(): void {
    controlKeys.forEach((key) => {
      markControlDirty(controls[key as keyof FormGroupConfig<T>], false);
    });
    trackPristineValues();
  }

  function commitPendingInput(): void {
    _pendingInDueOrder(getLeaves(controlKeys)).forEach(({ control }) => {
      try {
        control._flushPendingOperations?.();
      } catch {
        return;
      }
    });
  }

  function submit(): T | null {
    commitPendingInput();
    markAsTouched();
    return isValid() ? value() : null;
  }

  function validate(): boolean {
    commitPendingInput();
    markAsTouched();
    return isValid();
  }

  function get<K extends keyof T>(field: K): T[K] {
    return getControlValue(controls[field as keyof FormGroupConfig<T>]) as T[K];
  }

  function getControl<K extends keyof T>(
    field: K,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): SignalPlus<any> | SignalFormGroup<any> {
    return controls[field as keyof FormGroupConfig<T>];
  }

  const group: SignalFormGroup<T> = {
    value,
    isValid,
    isDirty,
    isTouched,
    errors,
    setValue,
    patchValue,
    reset,
    markAsTouched,
    markAsUntouched,
    markAsDirty,
    markAsPristine,
    submit,
    validate,
    get,
    getControl,
  };
  valueAppliers.set(group, (newValue) =>
    applyValues(newValue as Partial<T>, false),
  );
  return group;
}
