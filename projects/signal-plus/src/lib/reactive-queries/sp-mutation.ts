import { computed, DestroyRef, inject, signal, untracked } from '@angular/core';
import { MutationResult } from './interfaces';
import { getGlobalQueryClient } from './global-query-client';
import { runCallback } from '../utils/run-callback';
import { toError } from '../utils/values';
import { OptimisticUpdate } from './query-cache';
import { isSameValue } from './query-key';
import { MutationOptions, MutationState } from './query-types';

interface MutationCall<TData, TVariables> {
  variables: TVariables;
  promise?: Promise<TData>;
}

/**
 * Creates a mutation for server-side data updates.
 *
 * @template TData - The type of data returned by the mutation
 * @template TVariables - The type of variables passed to the mutation
 * @param options - Mutation configuration options
 * @returns MutationResult with reactive signals (data, isLoading, error, etc.)
 *
 * @example
 * ```typescript
 * const updateUser = spMutation({
 *   mutationFn: async (data: UpdateUserData) => updateUserAPI(data),
 *   onSuccess: () => queryClient.invalidateQueries(['users'])
 * });
 *
 * await updateUser.mutate({ name: 'Jane' });
 * updateUser.isLoading(); // Signal<boolean>
 * ```
 */
export function spMutation<TData = unknown, TVariables = unknown>(
  options: MutationOptions<TData, TVariables>,
): MutationResult<TData, TVariables> {
  let destroyRef: DestroyRef | null = null;
  try {
    destroyRef = inject(DestroyRef, { optional: true });
  } catch {
    // Not in injection context - cleanup will be manual via reset()
  }

  const queryClient = getGlobalQueryClient();

  const dataSignal = signal<TData | undefined>(undefined);
  const errorSignal = signal<Error | null>(null);
  const isLoadingSignal = signal(false);
  const isSuccessSignal = signal(false);
  const isErrorSignal = signal(false);
  const isIdleSignal = signal(true);
  const variablesSignal = signal<TVariables | undefined>(undefined);
  let isDestroyed = false;

  let latestCall: MutationCall<TData, TVariables> | null = null;

  const updateState = (
    call: MutationCall<TData, TVariables>,
    state: Partial<MutationState<TData>>,
  ): void => {
    if (call !== latestCall) {
      return;
    }
    untracked(() => {
      if ('data' in state) dataSignal.set(state.data);
      if (state.error !== undefined) errorSignal.set(state.error);
      if (state.isLoading !== undefined) isLoadingSignal.set(state.isLoading);
      if (state.isSuccess !== undefined) isSuccessSignal.set(state.isSuccess);
      if (state.isError !== undefined) isErrorSignal.set(state.isError);
      if (state.isIdle !== undefined) isIdleSignal.set(state.isIdle);
      if ('variables' in state) {
        variablesSignal.set(state.variables as TVariables);
      }
    });
  };

  const sendRequest = async (variables: TVariables): Promise<TData> => {
    const { retry = 0, retryDelay = 10 } = options;

    for (let attempt = 1; ; attempt++) {
      try {
        return await options.mutationFn(variables);
      } catch (error) {
        const shouldRetry =
          typeof retry === 'function'
            ? retry(attempt, toError(error))
            : attempt <= retry;

        if (!shouldRetry) {
          throw error;
        }

        const delay =
          typeof retryDelay === 'function'
            ? retryDelay(attempt)
            : retryDelay * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  };

  const executeMutation = async (
    call: MutationCall<TData, TVariables>,
  ): Promise<TData> => {
    if (isDestroyed) {
      throw new Error('Mutation was destroyed');
    }

    const { variables } = call;
    const { optimisticUpdate: optimistic } = options;
    let optimisticUpdate: OptimisticUpdate | undefined;

    const settle = (
      shouldRefetch: boolean | undefined,
      runCallbacks: () => void,
    ): void => {
      const getFetchCount = () =>
        optimistic &&
        queryClient.getQueryState(optimistic.queryKey)?.fetchCount;
      const fetchCount = getFetchCount();
      runCallbacks();
      if (
        optimistic &&
        (shouldRefetch || optimistic.invalidateOnSettled) &&
        getFetchCount() === fetchCount
      ) {
        queryClient.invalidateQueries(optimistic.queryKey);
      }
    };

    updateState(call, {
      isLoading: true,
      isSuccess: false,
      isError: false,
      isIdle: false,
      variables,
      error: null,
    });

    let result: TData;
    try {
      if (optimistic) {
        optimisticUpdate = queryClient._applyOptimisticUpdate(
          optimistic.queryKey,
          (oldValue) => optimistic.updater(oldValue, variables),
        );
      }

      if (options.onMutate) {
        await options.onMutate(variables);
      }

      result = await sendRequest(variables);
    } catch (reason) {
      const error = toError(reason);
      const shouldRefetch =
        optimistic?.rollbackOnError === false
          ? optimisticUpdate?.commit()
          : optimisticUpdate?.rollback();

      updateState(call, {
        error,
        isLoading: false,
        isSuccess: false,
        isError: true,
        isIdle: false,
      });
      settle(shouldRefetch, () => {
        runCallback('onError', () => options.onError?.(error, variables));
        runCallback('onSettled', () =>
          options.onSettled?.(undefined, error, variables),
        );
      });
      throw reason;
    }

    const shouldRefetch = optimisticUpdate?.commit();
    updateState(call, {
      data: result,
      isLoading: false,
      isSuccess: true,
      isError: false,
      isIdle: false,
    });
    settle(shouldRefetch, () => {
      runCallback('onSuccess', () => options.onSuccess?.(result, variables));
      runCallback('onSettled', () =>
        options.onSettled?.(result, null, variables),
      );
    });
    return result;
  };

  const mutate = (variables: TVariables): Promise<TData> => {
    if (latestCall?.promise && isSameValue(latestCall.variables, variables)) {
      return latestCall.promise;
    }

    const call: MutationCall<TData, TVariables> = { variables };
    latestCall = call;
    call.promise = executeMutation(call).finally(() => {
      if (latestCall === call) {
        latestCall = null;
      }
    });
    return call.promise;
  };

  const reset = (): void => {
    latestCall = null;
    untracked(() => {
      dataSignal.set(undefined as unknown as TData);
      errorSignal.set(null);
      isLoadingSignal.set(false);
      isSuccessSignal.set(false);
      isErrorSignal.set(false);
      isIdleSignal.set(true);
      variablesSignal.set(undefined as unknown as TVariables);
    });
  };

  if (destroyRef) {
    destroyRef.onDestroy(() => {
      isDestroyed = true;
      latestCall = null;
    });
  }

  return {
    data: computed(() => dataSignal()),
    error: computed(() => errorSignal()),
    isLoading: computed(() => isLoadingSignal()),
    isSuccess: computed(() => isSuccessSignal()),
    isError: computed(() => isErrorSignal()),
    isIdle: computed(() => isIdleSignal()),
    variables: computed(() => variablesSignal()),
    mutate,
    mutateAsync: mutate,
    reset,
  };
}

/**
 * Helper to create a mutation with simpler syntax.
 *
 * @template TData - The type of data returned
 * @template TVariables - The type of variables passed
 * @param mutationFn - Function that performs the mutation
 * @param options - Additional configuration (optional)
 * @returns MutationResult with reactive signals
 *
 * @example
 * ```typescript
 * const updateUser = createMutation(
 *   (data: UpdateUserData) => updateUserAPI(data),
 *   { onSuccess: () => console.log('Updated!') }
 * );
 * ```
 */
export function createMutation<TData = unknown, TVariables = unknown>(
  mutationFn: (variables: TVariables) => Promise<TData>,
  options?: Omit<MutationOptions<TData, TVariables>, 'mutationFn'>,
): MutationResult<TData, TVariables> {
  return spMutation({
    mutationFn,
    ...options,
  });
}
