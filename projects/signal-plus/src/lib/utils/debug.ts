import { DebugSignalState } from '../models/developer-experience.model';
import { _getModuleScope, _resolveScope, SignalPlusScope } from '../core/scope';
import { isBrowser } from './platform';

type DebugRegistry = SignalPlusScope['debug'];

const registryOf = (scope: SignalPlusScope): DebugRegistry =>
  (isBrowser() ? _getModuleScope() : scope).debug;

const currentRegistry = (): DebugRegistry => registryOf(_resolveScope());

const ensureState = (
  { states }: DebugRegistry,
  name: string,
): DebugSignalState => {
  const existing = states.get(name);
  if (existing) {
    return existing;
  }

  const created: DebugSignalState = {
    name,
    updates: 0,
    enabled: true,
    lastValue: undefined,
    lastUpdated: null,
  };
  states.set(name, created);
  return created;
};

export function _trackDebugSignal<T>(
  scope: SignalPlusScope,
  name: string,
  initialValue: T,
): void {
  const registry = registryOf(scope);
  const state = ensureState(registry, name);
  registry.owners.set(name, (registry.owners.get(name) ?? 0) + 1);
  if (!registry.isEnabled || !state.enabled) {
    return;
  }

  state.lastValue = initialValue;
  if (state.lastUpdated === null) {
    state.lastUpdated = Date.now();
  }
}

export function _releaseDebugSignal(
  scope: SignalPlusScope,
  name: string,
): void {
  const { owners, states } = registryOf(scope);
  const remaining = (owners.get(name) ?? 0) - 1;
  if (remaining > 0) {
    owners.set(name, remaining);
    return;
  }
  owners.delete(name);

  const state = states.get(name);
  if (state?.enabled) {
    states.delete(name);
  } else if (state) {
    state.lastValue = undefined;
  }
}

export function _recordDebugUpdate<T>(
  scope: SignalPlusScope,
  name: string,
  value: T,
): void {
  const registry = registryOf(scope);
  const state = ensureState(registry, name);
  if (!registry.isEnabled || !state.enabled) {
    return;
  }

  state.lastValue = value;
  state.updates += 1;
  state.lastUpdated = Date.now();
}

export const spDebug = {
  trackSignal<T>(name: string, initialValue: T): void {
    _trackDebugSignal(_resolveScope(), name, initialValue);
  },

  recordUpdate<T>(name: string, value: T): void {
    _recordDebugUpdate(_resolveScope(), name, value);
  },

  enable(name: string): void {
    ensureState(currentRegistry(), name).enabled = true;
  },

  disable(name: string): void {
    ensureState(currentRegistry(), name).enabled = false;
  },

  enableAll(): void {
    currentRegistry().isEnabled = true;
  },

  disableAll(): void {
    currentRegistry().isEnabled = false;
  },

  getActiveSignals(): string[] {
    return Array.from(currentRegistry().states.values())
      .filter((state) => state.enabled)
      .map((state) => state.name);
  },

  exportState(): DebugSignalState[] {
    return Array.from(currentRegistry().states.values()).map((state) => ({
      ...state,
    }));
  },

  clear(): void {
    const registry = currentRegistry();
    registry.states.clear();
    registry.owners.clear();
    registry.isEnabled = true;
  },
};
