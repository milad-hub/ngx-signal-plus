/**
 * Public API Surface of ngx-signal-plus
 *
 * This file exports all public functionality of the ngx-signal-plus library.
 * Everything exported here is considered stable and follows semantic versioning.
 */

// Core Signal Creation
export { sp, spCounter, spForm, spToggle } from './lib/utils/create';

// Signal Enhancement
export { enhance } from './lib/utils/enhance';

// Core Services
export {
  provideSignalPlus,
  SignalPlusScope,
  spSignalBuilder,
  spSignalPlusService,
} from './lib/core';
export type { PendingTaskRegistry, SignalPlusScopeOptions } from './lib/core';

// Models and Types
export type {
  AsyncValidator,
  BuilderOptions,
  DebugSignalState,
  SignalPerformanceState,
  ErrorHandler,
  FormNumberOptions,
  // Form Types
  FormTextOptions,
  ReadonlySignalPlus,
  // State Types
  SignalHistory,
  SignalOptions,
  // Core Types
  SignalPlus,
  SignalState,
  SpEffectController,
  SpEffectOptions,
  SpMonitorOptions,
  Transform,
  // Function Types
  Validator,
} from './lib/models';
export type {
  AsyncStateOptions,
  SignalAsync,
} from './lib/models/async-state.model';
export type {
  CollectionOptions,
  SignalCollection,
} from './lib/models/collection.model';

// Signal Operators
export {
  spCombineLatest,
  spDebounceTime,
  spDelay,
  spDistinctUntilChanged,
  spFilter,
  spMap,
  spMerge,
  spSkip,
  spTake,
  spThrottleTime,
} from './lib/operators';

// Utilities and Presets
export {
  spAll,
  spAny,
  spAsync,
  spCollection,
  spCombine,
  spComputed,
  spDebug,
  spEffect,
  spMonitor,
  spPresets,
  spSchema,
  spSchemaValidator,
  spSchemaWithErrors,
  spValidators,
} from './lib/utils';
export type {
  SafeParseLike,
  SchemaLike,
  SchemaValidationResult,
  ZodError,
  ZodErrorIssue,
  ZodLike,
} from './lib/utils';

// Middleware/Plugin System
export {
  spAnalyticsMiddleware,
  spClearMiddleware,
  spGetMiddlewareCount,
  spLoggerMiddleware,
  spRemoveMiddleware,
  spUseMiddleware,
} from './lib/utils';
export type { MiddlewareContext, SignalMiddleware } from './lib/models';

// State Management
export { spHistoryManager, spStorageManager } from './lib/managers';

// Transactions and Batching
export {
  spBatch,
  spGetModifiedSignals,
  spIsInBatch,
  spIsInTransaction,
  spIsTransactionActive,
  spTransaction,
} from './lib/utils/transactions';

// Error Utilities
export {
  SpError,
  SP_ERRORS,
  spCreateError,
  formatSpError,
} from './lib/utils/errors';
export { SpErrorCode } from './lib/models/errors.model';
export type { SpErrorContext, SpErrorInfo } from './lib/models/errors.model';
// Form Groups
export type {
  FormGroupConfig,
  FormGroupOptions,
  FormGroupValidator,
  SignalFormGroup,
} from './lib/models/form-group.model';
export { spFormGroup } from './lib/utils/form-group';

// Reactive Queries (React Query style)
export {
  createDependentQuery,
  createInfiniteQuery,
  createMutation,
  createQuery,
  getGlobalQueryClient,
  QueryClient,
  setGlobalQueryClient,
  spInfiniteQuery,
  spMutation,
  spQuery,
} from './lib/reactive-queries';
export type {
  MutationOptions,
  MutationResult,
  MutationState,
  InfiniteQueryOptions,
  InfiniteQueryResult,
  QueryKey,
  QueryOptions,
  QueryResult,
  QueryState,
} from './lib/reactive-queries';
