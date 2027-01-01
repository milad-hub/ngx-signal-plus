import {
  CreateEffectOptions,
  Signal,
  computed,
  effect,
  signal,
} from '@angular/core';
import {
  SpEffectController,
  SpEffectOptions,
} from '../models/developer-experience.model';
import { safeClearTimeout, safeSetTimeout } from './platform';

export function spEffect(
  callback: () => void,
  options: SpEffectOptions = {},
): SpEffectController {
  const paused = signal(false);
  let timeoutId: number | undefined | null = null;

  const cancelPendingRun = (): void => {
    if (timeoutId !== null) {
      safeClearTimeout(timeoutId);
      timeoutId = null;
    }
  };

  const runCallback = (): void => {
    if (paused()) {
      return;
    }

    if (options.condition && !options.condition()) {
      return;
    }

    const debounce = options.debounce ?? 0;
    if (debounce > 0) {
      timeoutId = safeSetTimeout(() => {
        timeoutId = null;
        if (options.condition && !options.condition()) {
          return;
        }
        callback();
      }, debounce);
      return;
    }

    callback();
  };

  const effectRef = effect(
    (onCleanup) => {
      onCleanup(cancelPendingRun);
      runCallback();
    },
    { allowSignalWrites: true } as CreateEffectOptions,
  );

  return {
    pause: () => {
      paused.set(true);
      cancelPendingRun();
    },
    resume: () => {
      paused.set(false);
    },
    destroy: () => {
      cancelPendingRun();
      effectRef.destroy();
    },
    isPaused: computed(() => paused()) as Signal<boolean>,
  };
}
