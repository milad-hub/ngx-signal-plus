# ngx-signal-plus API

This file documents the full public API exported by `projects/signal-plus/src/public-api.ts`.

For interactive Angular 20 examples, see the [examples application](../../examples/README.md).

## Table of Contents

- [Requirements](#requirements)
- [Install](#install)
- [Deprecation Policy](#deprecation-policy)
- [Scoping Library State (`provideSignalPlus`)](#scoping-library-state-providesignalplus)
- [Core Signal Creation](#core-signal-creation)
- [Enhance Existing Angular Signals](#enhance-existing-angular-signals)
- [SignalBuilder (exported as `spSignalBuilder`)](#signalbuilder-exported-as-spsignalbuilder)
- [SignalPlus Interface (runtime behavior)](#signalplus-interface-runtime-behavior)
- [Operators](#operators)
- [Developer Experience Utilities](#developer-experience-utilities)
- [Computed Enhancement](#computed-enhancement)
- [Form Groups](#form-groups)
- [Async State](#async-state)
- [Collection Utilities](#collection-utilities)
- [Middleware / Plugin System](#middleware--plugin-system)
- [Transactions and Batching](#transactions-and-batching)
- [Reactive Queries](#reactive-queries)
- [Schema Validation Helpers](#schema-validation-helpers)
- [Presets and Validators](#presets-and-validators)
- [Managers](#managers)
- [Error Utilities](#error-utilities)
- [Angular Component and Service Exports](#angular-component-and-service-exports)
- [SSR Safety](#ssr-safety)
- [Exported Types](#exported-types)

## Requirements

- Angular 16 through 22
- A TypeScript version supported by your Angular version

## Install

```bash
npm install ngx-signal-plus
```

## Deprecation Policy

Deprecated public APIs are marked in JSDoc and announced in the [changelog](../CHANGELOG.md). They remain available for at least one MINOR release and are removed only in a MAJOR release.

## Scoping Library State (`provideSignalPlus`)

The query client, the middleware registry, and the transaction and batch contexts are shared state. By default they live in module-level variables, which is correct in a browser — one page, one user — and wrong on a server, where one Node process serves every request: cached query data would cross users, a middleware registered while rendering one request would apply to all of them, and two concurrent requests would share one transaction flag.

`provideSignalPlus()` binds all of it to an environment injector, which under SSR means one per request.

```ts
import { bootstrapApplication } from "@angular/platform-browser";
import { provideSignalPlus } from "ngx-signal-plus";

bootstrapApplication(AppComponent, {
  providers: [provideSignalPlus({ defaultQueryOptions: { staleTime: 5000 } })],
});
```

It is opt-in and nothing breaks without it: every entry point falls back to the module-level state, which is exactly how the library behaved before this provider existed.

How a call site finds its scope:

- Called where an injector is reachable — a constructor, a field initializer, `runInInjectionContext` — it uses the provided scope.
- Called anywhere else, it uses the module fallback.
- A signal captures its scope when `build()` runs, because the write paths that follow have no injection context of their own. This is what lets a transaction opened in a request roll back the signals that request built.
- A transaction or batch opened outside an injection context still sees writes to signals built inside one, so mixing the two styles does not silently lose writes.

`setGlobalQueryClient()` still works and still targets the module-level scope when called outside an injection context. Treat it as browser-only; under SSR pass `defaultQueryOptions` to `provideSignalPlus()` instead, so each request gets its own client.

Zoneless server rendering needs one more option. Without zone.js, Angular does not know that a query is running and sends the page before the data arrives. Pass Angular's `PendingTasks` class so that rendering waits for running queries, including their retries. A query whose component is destroyed is no longer waited for, unless a `fetchQuery`, `prefetchQuery` or `refetchQueries` call still needs its request:

```ts
import { PendingTasks } from "@angular/core";
import { provideSignalPlus } from "ngx-signal-plus";

provideSignalPlus({ pendingTasks: PendingTasks });
```

Angular 18 calls the class `ExperimentalPendingTasks`. Earlier versions have neither the class nor zoneless rendering, which is why the library cannot use it by itself. Applications with zone.js do not need the option, and it has no effect in the browser. It covers the scope's own `QueryClient`, not one supplied through `setGlobalQueryClient()`.

Middleware follows the scope it was registered in. Register inside the injector — in a component or an `APP_INITIALIZER` — for it to apply to that request only; register at module top level and it stays global: it also runs for signals built in a provided scope, before the scope's own middleware. When both registered the same `name`, only the scope's one runs.

Each scope creates its own `QueryClient` on first use, and that client's cache schedules a garbage-collection timer. That timer is browser-only. Individual queries also use timers on the server, for `staleTime` and `cacheTime`, but these neither delay the response nor keep the Node process alive. Destroying the injector cancels all of them and releases the cached data. A client you supply through `setGlobalQueryClient()` is yours to manage and is left running.

## Core Signal Creation

### `sp(initialValue)`

Creates a configurable signal builder for any value type, with validation, transforms, persistence, and history support.

```ts
import { sp } from "ngx-signal-plus";

const price = sp(10)
  .validate((v) => v >= 0)
  .transform((v) => Math.round(v * 100) / 100)
  .withHistory(10)
  .build();

price.setValue(12.499);
console.log(price.value); // 12.5
```

### `spCounter(initial?, { min?, max? })`

Creates a number-focused signal with optional min/max constraints and built-in history behavior.

```ts
import { spCounter } from "ngx-signal-plus";

const counter = spCounter(0, { min: 0, max: 5 });
counter.update((v) => v + 1);
console.log(counter.value);
```

### `spToggle(initial?, key?)`

Creates a boolean signal optimized for toggle state, with optional local persistence via a storage key.

```ts
import { spToggle } from "ngx-signal-plus";

const darkMode = spToggle(false, "theme-mode");
darkMode.update((v) => !v);
console.log(darkMode.value);
```

When a key is given, the stored value is restored on construction, so a toggle created after a reload comes back as the user left it. The key is seeded with `initial` only when it holds nothing; an existing value always wins over `initial`. The stored payload is the plain JSON value (`true`), the same format every other persisted signal uses — an older `{"value":true}` payload is still read, and is rewritten in the plain form on the next write. A malformed payload leaves the toggle at `initial` and the key untouched. On the server nothing is read or written, and the toggle reports `initial`.

### `spForm`

Provides ready-made form-oriented signal factories for text, email, and number input patterns.

```ts
import { spForm } from "ngx-signal-plus";

const name = spForm.text("", { minLength: 3, maxLength: 20, debounce: 250 });
const email = spForm.email("", { debounce: 250 });
const age = spForm.number({ initial: 18, min: 0, max: 120, debounce: 200 });

console.log(name.value, name.isValid());
console.log(email.value, email.isValid());
console.log(age.value, age.isValid());
```

`spForm.email` is invalid while it is empty or malformed, with or without `debounce`. When debounced input is rejected, a field keeps its last accepted value and reports invalid until a later write is accepted or the field is reset.

`spForm.number` rounds every written value to a whole number and limits it to `min` and `max`. The initial value is limited but not rounded. For decimals, use `sp()` with your own `transform`.

## Enhance Existing Angular Signals

### `enhance(signal)`

Wraps an existing Angular signal with the SignalBuilder API so you can add advanced behavior incrementally. The enhanced signal and its source stay in sync in both directions: they share one underlying cell rather than the enhanced signal holding a copy.

```ts
import { signal } from "@angular/core";
import { enhance } from "ngx-signal-plus";

const base = signal(1);
const enhanced = enhance(base).persist("enhanced-number").distinct().withHistory(5).build();

base.set(2);
console.log(enhanced.value); // 2 — source changes are visible immediately

enhanced.setValue(3);
console.log(base()); // 3 — writes flow back to the source
```

Because the two share a cell, value propagation is synchronous and needs no injection context. Transforms and validators run on the enhanced signal's write path, so the source receives the transformed value and never receives one the validators rejected. `reset`, `undo` and `redo` write back the same way.

The source is read at `build()`, not at `enhance()`, so a change made between the two is preserved rather than overwritten. A persisted value still wins over the source at build time, and is written to the source so the two agree.

A write made **directly to the source** also updates the enhanced signal's history, persistence and subscribers, provided `build()` ran in an injection context — it needs one to observe the source. Outside an injection context the two still share a value, but a direct source write updates only `value`, leaving history, persistence and subscribers untouched. Transforms are not applied to a value written directly to the source: the source is taken as the authority for its own writes, and re-transforming would write a different value back and never settle.

A read-only source — a `computed`, or any `Signal` without `set`/`update` — is read through rather than copied, so its changes are still visible through the enhanced signal. Writing to a signal enhanced from a read-only source throws `SpError` `SRC_001` rather than silently diverging from it:

```ts
const readOnly = computed(() => base() * 10);
const view = enhance(readOnly).withHistory().build();

console.log(view.value); // follows readOnly
view.setValue(5); // throws SP-SRC_001
```

Value, validation, `isDirty` and `pipe` always use the source's current value. With `build()` in an injection context, source changes also reach history, persistence and subscribers. A stored value never replaces the source's value.

## SignalBuilder (exported as `spSignalBuilder`)

```ts
import { spSignalBuilder } from "ngx-signal-plus";

const s = new spSignalBuilder(0)
  .validate((n) => n >= 0)
  .monitor({ label: "counter", trackUpdates: true })
  .debounce(100)
  .onError(console.error)
  .build();

s.setValue(1);
```

Common builder methods:

- `validate`, `validateAsync`
- `transform`, `map`, `filter`
- `debounce`, `distinct`
- `persist`, `withHistory`
- `onError`, `debug`, `monitor`, `build`

`withHistory(n)` keeps the last `n` states, including the current one, so `withHistory(10)` allows nine undo steps, and 0 or 1 allows none. Without a number, history is unlimited.

`persist()` without a key stores nothing. An `undefined` value cannot be stored: its key is removed, and the next load starts from the initial value.

`map()` changes the type of the value. It keeps error handlers, history, debounce, `distinct` and the storage key, but not validators or transforms. Use a new storage key if the old one may still hold values of the earlier type.

Async validators run after a write, not for the initial value.

## SignalPlus Interface (runtime behavior)

`SignalPlus<T>` uses property-style values and signal-style reactive flags:

```ts
interface SignalPlus<T> {
  value: T;
  previousValue: T;
  initialValue: T;
  signal: Signal<T>;
  writable: WritableSignal<T>;
  set(value: T): void;
  setValue(value: T): void;
  update(fn: (current: T) => T): void;
  reset(): void;
  validate(): boolean;
  isValid: Signal<boolean>;
  errors: Signal<string[]>;
  isValidating: Signal<boolean>;
  asyncErrors: Signal<string[]>;
  isDirty: Signal<boolean>;
  hasChanged: Signal<boolean>;
  history: Signal<T[]>;
  undo(): void;
  redo(): void;
  subscribe(cb: (value: T) => void): () => void;
  pipe<R>(...ops: any[]): SignalPlus<R>;
  destroy(): void;
}
```

A persisted signal listens for changes from other tabs. When it is built in an injection context, such as a component's field initializer, that listener is removed when the context is destroyed. The signal itself keeps working, and input still waiting for its debounce is still stored. Build a signal that must outlive a component in a root service, or call `destroy()` yourself when there is no injection context.

- `writable` follows the same path as `setValue`: writes are validated, transformed, stored and recorded. For a signal enhanced from a writable source, it is the source itself.
- `hasChanged` compares the value with `previousValue`, and `isDirty` with `initialValue`, both by content. `Map`, `Set`, `Date` and nested objects are supported.
- With `debounce`, several `update()` calls within one delay build on each other. A rejected write is passed to `onError`. Without a handler, it is thrown from the timer. On the server there is no delay. A write still waiting when the last subscriber leaves is applied and stored when its delay ends, unless another tab stores a value after it was made; `destroy()` drops it.
- `reset`, `undo` and `redo` do nothing after `destroy()`.
- `pipe` infers the result type for up to four operators. Give the type yourself for more: `pipe<string>(...)`.

## Operators

An operator is a function from a signal to a signal, applied by calling it with the source: `spMap(fn)(source)`. Raw Angular signals have no `pipe` method, so operators are composed by nesting.

`spDebounceTime`, `spDelay`, `spThrottleTime`, `spSkip`, `spTake` and `spMerge` create effects and must be called from an injection context. Their writes run inside `untracked()`, so they work on every Angular version in the peer range, including 16 through 18, where a synchronous signal write inside an `effect()` throws `NG0600`. `spMap`, `spFilter`, `spDistinctUntilChanged` and `spCombineLatest` are computed-based and may be called anywhere.

`spDebounceTime` and `spDelay` schedule timers and cancel any pending one when the injection context is destroyed. `spThrottleTime` schedules no timer at all — it is leading-only and drops values inside the throttle window rather than deferring them — so a destroyed context leaves it with nothing to cancel. `spDelay` delivers every value in order, each after its own delay; use `spDebounceTime` to keep only the last one. The throttle window of `spThrottleTime` starts when the operator first runs, so a change soon after creation is dropped too.

### `spMap`, `spFilter`

Applies projection and predicate-style filtering to signal values. `spFilter` always passes `null` and `undefined`, and shows the source's first value even when the predicate rejects it.

```ts
import { signal } from "@angular/core";
import { spMap, spFilter } from "ngx-signal-plus";

const n = signal(2);
const mapped = spMap((v: number) => v * 10)(n);
const filtered = spFilter((v: number) => v > 0)(n);
```

### `spDebounceTime`, `spThrottleTime`, `spDelay`

Adds time-based control over signal emissions for smoothing bursts or deferring updates.

```ts
import { signal } from "@angular/core";
import { spDebounceTime, spThrottleTime, spDelay } from "ngx-signal-plus";

const input = signal("");
const debounced = spDebounceTime<string>(300)(input);
const throttled = spThrottleTime<string>(100)(input);
const delayed = spDelay<string>(200)(input);
```

### `spDistinctUntilChanged`, `spSkip`, `spTake`

Helps reduce noise by removing duplicates and limiting which emissions are passed through.

```ts
import { signal } from "@angular/core";
import { spDistinctUntilChanged, spSkip, spTake } from "ngx-signal-plus";

const source = signal([1, 2, 3, 4]);
const distinct = spDistinctUntilChanged<number[]>()(source);
const skipped = spSkip<number[]>(1)(source);
const taken = spTake<number[]>(2)(source);
```

### `spMerge`, `spCombineLatest`

Combines multiple signals either by forwarding latest changes or by synchronizing latest values.

```ts
import { signal } from "@angular/core";
import { spMerge, spCombineLatest } from "ngx-signal-plus";

const a = signal(1);
const b = signal(2);

const merged = spMerge(a, b);
const combined = spCombineLatest([a, b]);
```

`spMerge` tracks its sources on the server as well as in the browser. It previously created its effects only in a browser, so under SSR it returned a signal permanently frozen at the first source's initial value.

## Developer Experience Utilities

### `spCombine`, `spAll`, `spAny`

Provides signal-composition helpers for combining values and evaluating boolean signal groups.

```ts
import { signal } from "@angular/core";
import { spAll, spAny, spCombine } from "ngx-signal-plus";

const first = signal("John");
const last = signal("Doe");
const fullName = spCombine([first, last], (f, l) => `${f} ${l}`);

const isAdult = signal(true);
const hasEmail = signal(false);
const allValid = spAll([isAdult, hasEmail]);
const anyValid = spAny([isAdult, hasEmail]);

console.log(fullName(), allValid(), anyValid());
```

### `spDebug` and builder `.debug(label)`

Tracks signal updates and exports current debug state.

```ts
import { sp, spDebug } from "ngx-signal-plus";

const counter = sp(0).debug("counter").build();
counter.setValue(1);
counter.setValue(2);

console.log(spDebug.getActiveSignals());
console.log(spDebug.exportState());
```

On a server with `provideSignalPlus()`, each request has its own debug state. Read it inside that request's injection context.

### `spMonitor`

Collects opt-in signal performance metrics for update frequency and execution cost tracking.

```ts
import { spMonitor } from "ngx-signal-plus";

spMonitor.trackSignal("counter");
spMonitor.recordUpdate("counter", 4.2);

console.log(spMonitor.getHotSignals());
console.log(spMonitor.getSlowSignals(2));
console.log(spMonitor.exportMetrics("json"));
```

`getSlowSignals()` without an argument uses the `slowThresholdMs` given to `.monitor()`, or 16 ms. Debug and monitor records of a built signal are removed when it is destroyed, or with the injection context it was built in.

### `spEffect(callback, options?)`

Creates controllable effects with optional condition and debounce handling.

```ts
import { signal } from "@angular/core";
import { spEffect } from "ngx-signal-plus";

const count = signal(0);
const controller = spEffect(() => console.log("count changed", count()), { condition: () => count() > 0, debounce: 200 });

controller.pause();
controller.resume();
controller.destroy();
```

## Computed Enhancement

### `spComputed(fn, options?)`

Creates a derived `ReadonlySignalPlus<T>` value with optional validation, transform, persistence, and history tracking.

Validation note: `options.validate` can return `true`, `false`, or a string message. String results are surfaced through `errors: Signal<string[]>`.

```ts
import { signal } from "@angular/core";
import { spComputed } from "ngx-signal-plus";

const first = signal("John");
const last = signal("Doe");

const fullName = spComputed(() => `${first()} ${last()}`, {
  persist: "full-name",
  historySize: 5,
  validate: (v) => v.length > 0,
});

console.log(fullName.value);
```

`spComputed()` does not expose mutable APIs such as `set`, `setValue`, `update`, or `pipe`. Writing through `writable` throws `SpError` `SRC_001`.

The value is always current, without waiting for effects. `undo()` and `redo()` show an earlier value until a source changes. `persist` saves the latest value for other code to read. It is not used as a starting value, because the computed value is newer.

## Form Groups

### `spFormGroup(config, options?)`

Combines multiple controls into a structured group with aggregate validity, touched/dirty state, and errors.

```ts
import { spForm, spFormGroup } from "ngx-signal-plus";

const login = spFormGroup(
  {
    email: spForm.email(""),
    password: spForm.text("", { minLength: 8 }),
  },
  {
    validators: [(v) => (v.password.length >= 8 ? true : "Password too short")],
  },
);

login.patchValue({ email: "user@example.com" });
console.log(login.value(), login.isValid(), login.errors());
```

`submit()` and `validate()` apply input still waiting for a control's debounce before they check the group. `submit()` returns the values, or `null` when the group is invalid.

`setValue()` and `patchValue()` apply all given values or, when a control rejects one, none of them, and throw. Debounced controls check the value at once, together with the other values given and input still waiting in the group, and apply it after their delay. `errors()` shows each validator's message, `Validation failed` when the validator returned `false`, and `Invalid` when there is no message. Groups that share a control share its touched and dirty state.

`markAsPristine()` keeps the current values and makes them the baseline for the group's `isDirty()`. Use `reset()` to go back to the initial values.

Pass `persistKey` to save the group's values to `localStorage` and restore them on the next load. Every committed change is saved, including one made through `getControl()`; a debounced control is saved when its value lands. On restore, a stored field that fails its control's validation is skipped and the others are still applied. It stores every control as plain text, so never use it on a group that holds a password, a token, or other sensitive data.

## Async State

### `spAsync(options)`

Builds a reusable async state container with loading, error, retry, cache, and manual refetch controls.

`reset()` cancels a waiting `autoFetch` and invalidates in-flight work, so an earlier fetch or retry cannot overwrite the reset state. `mutate()` also wins over a fetch already in flight. `invalidate()` does not cancel active work, but its response is not cached, and the next `refetch()` starts a new request. An error thrown by `onSuccess` or `onError` is logged and does not change the result or cause a retry.

```ts
import { spAsync } from "ngx-signal-plus";

const users = spAsync<{ id: string; name: string }[]>({
  fetcher: () => fetch("/api/users").then((r) => r.json()),
  initialValue: null,
  retryCount: 2,
  retryDelay: 300,
  cacheTime: 5000,
  autoFetch: true,
});

await users.refetch();
console.log(users.data(), users.loading(), users.error());
```

## Collection Utilities

### `spCollection(options)`

Creates an ID-based collection helper for CRUD, querying, and optional undo/redo history support.

```ts
import { spCollection } from "ngx-signal-plus";

type Todo = { id: string; title: string; done: boolean };

const todos = spCollection<Todo>({
  idField: "id",
  initialValue: [],
  persist: "todos",
  withHistory: true,
});

todos.add({ id: "1", title: "Write docs", done: false });
todos.update("1", { done: true });
console.log(todos.findById("1"));
console.log(todos.count(), todos.isEmpty());
```

`update` can change an item's id, and returns `false` when another item already has the new one. `updateMany` applies its changes in order, also when an id appears twice. `withHistory` keeps the last 50 states, or `maxHistory`. Collection changes inside a transaction roll back with it.

## Middleware / Plugin System

### Register middleware (`spUseMiddleware`)

Registers middleware hooks that run during signal updates for cross-cutting concerns. Registered middleware is executed by built signals in normal `set`, `setValue`, and `update` paths. When a transaction rolls back, `onSet` does not run; the optional `onRollback` hook receives the discarded value as `oldValue` and the restored one as `newValue`.

```ts
import { spUseMiddleware, spLoggerMiddleware } from "ngx-signal-plus";

spUseMiddleware(spLoggerMiddleware("[APP]"));
```

### Analytics middleware (`spAnalyticsMiddleware`)

Sends normalized signal change events to your tracking or telemetry pipeline.

```ts
import { spUseMiddleware, spAnalyticsMiddleware } from "ngx-signal-plus";

spUseMiddleware(
  spAnalyticsMiddleware((event) => {
    console.log(event.name, event.oldValue, event.newValue, event.timestamp);
  }),
);
```

A rollback is reported as one more event. Middleware names are unique, so pass a second argument to run more than one tracker: `spAnalyticsMiddleware(tracker, "billing")`.

### Manage middleware (`spRemoveMiddleware`, `spClearMiddleware`, `spGetMiddlewareCount`)

Provides lifecycle controls for middleware registration and registry inspection.

```ts
import { spRemoveMiddleware, spClearMiddleware, spGetMiddlewareCount } from "ngx-signal-plus";

console.log(spGetMiddlewareCount());
spRemoveMiddleware("sp-logger");
spClearMiddleware();
```

## Transactions and Batching

### `spTransaction`

Runs a block atomically. Persisted signals are written to storage once, when the transaction ends, and a rolled-back write is never stored. Every signal written inside the block is tracked automatically, and if the block throws, each tracked signal is restored to the value it held before the block ran. No registration call is required.

```ts
import { sp, spTransaction } from "ngx-signal-plus";

const a = sp(0).build();
const b = sp(0).build();

spTransaction(() => {
  a.setValue(10);
  b.setValue(20);
});

try {
  spTransaction(() => {
    a.setValue(99);
    b.setValue(99);
    throw new Error("something went wrong");
  });
} catch {
  // a.value and b.value are back to 10 and 20
}
```

Writes made through `set`, `setValue`, `update`, `reset`, `undo` and `redo` are all tracked, and so are changes to an `spCollection`. Debounced writes land when the block ends, without waiting for their delay, and one that fails validation rolls the transaction back. This includes debounced writes that subscribers make meanwhile; if those never stop, the transaction fails. The error thrown out of a failed transaction is a `TransactionError` carrying `modifiedSignals`, `originalValues`, `attemptedValues` and `rollbackSuccessful`. Transactions cannot be nested; a nested call rejects, which fails the outer transaction and rolls it back.

The block must be synchronous, because a write made after an `await` would be outside the transaction. An `async` block fails with a `TransactionError` before it runs. When the build compiles `async` functions to an older form, as the Angular CLI does for applications with zone.js, or when a plain function returns a promise, the library can only tell once the block has returned: it throws the same error and rolls back the writes made so far, but JavaScript cannot stop the rest of the block, so writes after the first `await` still happen. Treat the error as a bug to fix rather than one to catch, and do the asynchronous work first:

```ts
const user = await loadUser();
spTransaction(() => {
  a.setValue(user.a);
  b.setValue(user.b);
});
```

### `spBatch`

Groups multiple updates so subscribers are notified once per signal when the block exits, with that signal's final value, instead of once per write.

```ts
import { sp, spBatch } from "ngx-signal-plus";

const x = sp(1).build();
const y = sp(2).build();

x.subscribe((value) => console.log("x", value));

spBatch(() => {
  x.setValue(10);
  x.setValue(20);
  y.setValue(y.value + 1);
});
// x logged once, with 20
```

Notifications are coalesced per signal and delivered in order of first write. Debug recording and async validation are deferred with them, so a batch produces no intermediate reactions. Signals written outside a batch notify immediately, as before.

`spBatch` does not roll back. If the block throws, the writes stand and the pending notifications are still delivered before the error propagates, so subscribers never observe stale state. Nested `spBatch` calls join the outermost batch, which owns the single flush. A subscriber that writes during the flush notifies immediately and replaces that signal's waiting value, and a signal destroyed inside the batch delivers nothing.

### Transaction state helpers

Exposes runtime flags and tracked-signal helpers for transaction and batch-aware logic.

```ts
import { spIsTransactionActive, spIsInTransaction, spIsInBatch, spGetModifiedSignals } from "ngx-signal-plus";

spTransaction(() => {
  console.log(spIsTransactionActive()); // true
  console.log(spIsInTransaction(a)); // false — a has not been written yet
  a.setValue(1);
  console.log(spIsInTransaction(a)); // true
  console.log(spGetModifiedSignals()); // [a]
});
```

`spIsTransactionActive()` reports whether a transaction is open. `spIsInTransaction(signal)` reports whether that specific signal has been written during the open transaction, and is a pure query — calling it does not register the signal or arm rollback. `spGetModifiedSignals()` returns the written signals in order of first write, each listed once.

## Reactive Queries

### Setup `QueryClient`

Initializes query caching behavior and defaults used by query and mutation helpers.

```ts
import { QueryClient, setGlobalQueryClient } from "ngx-signal-plus";

const client = new QueryClient({
  defaultOptions: { staleTime: 3000, retry: 1 },
});

setGlobalQueryClient(client);
```

### `spQuery` / `createQuery`

Defines reactive, cached server-state reads with refetching and stale-state handling.

Query results expose an idempotent `destroy()` method for manual cleanup. Signal-based `enabled` values react to changes when the query is created in an Angular injection context; outside one, the initial value is used without polling.

For a shared cached query, `enabled` is evaluated per observer, so a disabled consumer does not prevent another enabled consumer from fetching. A disabled query still shows what is in the cache, and `refetch()` still works.

A key can contain signals, as in `["user", userId]`. In an injection context the query moves to the matching cache entry when they change; outside one, they are read at creation and before each refetch. A response is not stored if the key changed while it was loading, and `initialData` applies only to the first key. Entries are identified by the content of the key. The `equals` function of a `QueryKey` object is not used.

Set `cacheTime: 0` to evict an inactive query immediately. The time counts from the moment the last consumer is destroyed.

`placeholderData` is a value, or a function returning one, that `data()` shows while the first load runs. It is not cached, and `isLoading()` stays true. With `structuralSharing`, on by default, data that is equal after a refetch keeps its reference, so computed values and templates that use it do not run again. It applies to plain objects and arrays.

With `refetchOnWindowFocus`, on by default, focusing the window refetches stale data only. `isStale()` is always true with the default `staleTime` of 0. With `refetchInterval`, polling runs while the query has a consumer, also after a failed fetch.

A number for `retryDelay` is the delay before the first retry and doubles for each later one. Pass a function, such as `() => 1000`, for a fixed delay.

```ts
import { spQuery, createQuery } from "ngx-signal-plus";

const usersQuery = spQuery({
  queryKey: ["users"],
  queryFn: () => fetch("/api/users").then((r) => r.json()),
  staleTime: 5000,
});

const userQuery = createQuery(["user", "1"], () => fetch("/api/user/1").then((r) => r.json()), { retry: 2 });

await usersQuery.refetch();
usersQuery.invalidate();
```

#### Query state

A query occupies exactly one of four positions, and the signals naming them are mutually exclusive — never two at once:

| Signal      | Meaning                                                                                                                        |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `isIdle`    | There is no data and nothing is running: nothing has been loaded yet, or the first load was cancelled.                         |
| `isLoading` | A fetch is in flight and there is no data to show yet.                                                                         |
| `isSuccess` | The last fetch, or a direct cache write, produced data, or a refetch has cleared an earlier error and data is still available. |
| `isError`   | The last fetch failed. `data` may still hold the previous value, but the query does not claim success.                         |

`isFetching` and `isStale` sit outside that set on purpose. A background refetch of data already present is both fetching and successful, and staleness is orthogonal to all four.

A query created with `initialData` starts as `isSuccess`, not `isIdle`, and starts stale so it still refetches on its first subscription. A failed refetch after a success reports `isError` with `isSuccess` false.

Every state change reaches subscribed observers, including the transition to stale for entries written straight into the cache with `setQueryData`. Reading a query with `getState()` never changes it.

#### Writes, invalidation and callbacks

- `setQueryData` during a fetch wins: the response of that fetch is ignored and the entry is marked stale. If the write was an updater function on a key that had no data yet, a watched query fetches again at once, because the written value may be incomplete.
- `setQueryData` on a new key stores a value without a fetcher. The first `spQuery` or `fetchQuery` on that key supplies one. A plain value counts as fresh for `staleTime`; an updater function's result, or `markStale`, makes it stale.
- `invalidateQueries` during a fetch lets that fetch finish, and then a watched query fetches once more.
- `onSuccess`, `onError` and `onSettled` run after the state is updated. An error thrown by one is logged to the console and never causes a retry.

### `spMutation` / `createMutation`

Defines tracked write operations with loading/error/success state and retry hooks.

```ts
import { spMutation, createMutation } from "ngx-signal-plus";

const saveUser = spMutation({
  mutationFn: (payload: { name: string }) => fetch("/api/user", { method: "POST", body: JSON.stringify(payload) }).then((r) => r.json()),
});

await saveUser.mutate({ name: "Jane" });

const deleteUser = createMutation((id: string) => fetch(`/api/user/${id}`, { method: "DELETE" }).then((r) => r.json()));

await deleteUser.mutateAsync("1");
```

Calls with different input run side by side, each with its own request, callbacks and promise. The signals (`data`, `error`, `isLoading`, `variables`) follow the latest call. Requests can reach the server in any order, so `await` each call when order matters. Repeating the latest call with equal input while it is running returns the same promise and sends nothing. Plain objects, arrays and dates are compared by content; anything else, such as a `File` or a class instance, by reference.

`retry` repeats only `mutationFn`. If `onMutate` rejects, the request is not sent and the mutation fails. `reset()` clears the state at once; a request already sent still runs its callbacks but no longer changes the signals.

### Global client getter

Returns the shared query client instance so you can invalidate or update cache globally.

```ts
import { getGlobalQueryClient } from "ngx-signal-plus";

const qc = getGlobalQueryClient();
qc.invalidateQueries(["users"]);
```

### `createDependentQuery`

Creates a query that enables when every dependency is defined, non-null, and not `false`. Values such as `0` and `''` remain valid dependencies.

While a dependency is missing, the query shows no data. `initialData` applies only to the first dependency values the query loads, so it never appears for another user. Put the dependency in the key, as below, so that each value has its own cache entry. With a fixed key, changing a dependency drops the cached data and fetches again, and queries with different dependency values overwrite each other.

```ts
import { signal } from "@angular/core";
import { createDependentQuery } from "ngx-signal-plus";

const userId = signal<string | null>(null);

const profileQuery = createDependentQuery(["profile", userId], () => fetch(`/api/profile/${userId()}`).then((r) => r.json()), [userId], { staleTime: 5000 });
```

### `spInfiniteQuery` / `createInfiniteQuery`

Handles paginated and infinite-scroll patterns with page tracking and next-page fetching.

Pages are stored in the query cache as one entry. `refetch()` and `invalidateQueries` load again every page that was loaded, and queries on one key share their pages and requests. Return `undefined` or `null` from `getNextPageParam` when there is no next page. `fetchNextPage()` waits for a reload in progress, and calls made while the next page is loading share its request. A `refetch()` or invalidation during that time reloads every page once it has arrived. Infinite queries do not refetch by age, on window focus or on reconnect.

Infinite-query results expose the same idempotent `destroy()` cleanup method. Angular-owned queries are cleaned up with their owner.

```ts
import { spInfiniteQuery } from "ngx-signal-plus";

const feed = spInfiniteQuery<number[], number>({
  queryKey: ["feed"],
  queryFn: (page) => fetch(`/api/feed?page=${page}`).then((r) => r.json()),
  initialPageParam: 1,
  getNextPageParam: (_lastPage, allPages) => allPages.length + 1,
});

await feed.fetchNextPage();
console.log(feed.pages(), feed.hasNextPage());
```

### Optimistic mutation updates

Updates cached query data immediately, then rolls back automatically if the mutation fails. Only the failed mutation's change is undone: pending updates and direct writes made after it are applied again without it, so `updater` can run more than once and must return a new value instead of changing `current`.

The result of any fetch that overlaps a pending optimistic update is ignored, because it may not include the change. The query is invalidated once the last pending update settles.

```ts
import { spMutation } from "ngx-signal-plus";

const addTodo = spMutation({
  mutationFn: (title: string) => fetch("/api/todos", { method: "POST", body: JSON.stringify({ title }) }).then((r) => r.json()),
  optimisticUpdate: {
    queryKey: ["todos"],
    updater: (current: { title: string }[] = [], title) => [...current, { title }],
    rollbackOnError: true,
    invalidateOnSettled: true,
  },
});
```

### Query prefetching

Warms the cache ahead of navigation or user intent to reduce loading states on next screen. It sends no request while the cached data is fresh, so set `staleTime` to benefit from it. The promise rejects when the request fails.

```ts
import { getGlobalQueryClient } from "ngx-signal-plus";

const qc = getGlobalQueryClient();
await qc.prefetchQuery(["users"], {
  queryKey: ["users"],
  queryFn: () => fetch("/api/users").then((r) => r.json()),
});
```

## Schema Validation Helpers

The schema helpers use structural typing and add no schema-library dependency. The examples below assume that your application has installed Zod; compatible schema libraries can be used instead.

### `spSchema`

Converts a schema parser into a boolean validator compatible with signal validation APIs.

```ts
import { z } from "zod";
import { spSchema } from "ngx-signal-plus";

const userSchema = z.object({ email: z.string().email() });
const validateUser = spSchema(userSchema);

console.log(validateUser({ email: "a@b.com" })); // true
```

### `spSchemaWithErrors`

Returns structured `{ valid, errors }` output for schema-based validation workflows.

```ts
import { z } from "zod";
import { spSchemaWithErrors } from "ngx-signal-plus";

const schema = z.object({ age: z.number().min(18) });
const validateWithErrors = spSchemaWithErrors(schema);

console.log(validateWithErrors({ age: 12 }));
```

### `spSchemaValidator`

Provides both boolean and detailed-error validation methods from a single schema adapter.

```ts
import { z } from "zod";
import { spSchemaValidator } from "ngx-signal-plus";

const schema = z.object({ name: z.string().min(1) });
const validator = spSchemaValidator(schema);

console.log(validator.validate({ name: "" }));
console.log(validator.validateWithErrors({ name: "" }));
```

## Presets and Validators

### `spPresets`

Offers preconfigured builders for common scenarios like counters, toggles, and search fields.

```ts
import { spPresets } from "ngx-signal-plus";

const c = spPresets.counter({ initial: 0, min: 0, max: 100 }).build();
const t = spPresets.toggle(false).build();
const f = spPresets.formInput({ initial: "", debounce: 200 }).build();
const s = spPresets.searchField("").build();
const p = spPresets.persistentToggle(false, "pref-key").build();

console.log(c.value, t.value, f.value, s.value, p.value);
```

### `spValidators`

Provides reusable validator helpers grouped by type, including async validator factories.

```ts
import { spValidators } from "ngx-signal-plus";

const isPositive = spValidators.number.positive(5);
const isShortEnough = spValidators.string.maxLength(10)("hello");
const asyncUnique = spValidators.async.unique(async (v: string) => v !== "taken");

console.log(isPositive, isShortEnough);
await asyncUnique("new-name");
```

## Managers

### `spHistoryManager`

Low-level history utility for manual undo/redo stacks outside SignalPlus instances.

```ts
import { spHistoryManager } from "ngx-signal-plus";

const history = new spHistoryManager<number>(0);
history.push(1);
history.push(2);
console.log(history.undo());
console.log(history.redo());
```

### `spStorageManager`

SSR-safe local storage helper with namespacing and typed load/save methods.

```ts
import { spStorageManager } from "ngx-signal-plus";

spStorageManager.save("user-settings", { theme: "dark" });
const settings = spStorageManager.load<{ theme: string }>("user-settings");
spStorageManager.remove("user-settings");
console.log(settings, spStorageManager.isAvailable());
```

## Error Utilities

### `SpError`, `SP_ERRORS`, `spCreateError`, `formatSpError`

Standardized error model and helpers for consistent diagnostics and guidance across the library.

```ts
import { SpError, SpErrorCode, SP_ERRORS, spCreateError, formatSpError } from "ngx-signal-plus";

const e1 = spCreateError(SpErrorCode.INIT_001);
const e2 = new SpError(SpErrorCode.VAL_001);

console.log(SP_ERRORS.INIT_001.message);
console.log(formatSpError(SpErrorCode.VAL_001, "Validation failed"));
console.log(e1, e2);
```

## Angular Service Exports

### `spSignalPlusService`

Injectable service wrapper for creating signals through a service-oriented API style.

```ts
import { inject } from "@angular/core";
import { spSignalPlusService } from "ngx-signal-plus";

const signalPlus = inject(spSignalPlusService);
const state = signalPlus.createSimple(0, { history: true });

state.setValue(1);
console.log(state.value);
```

## SSR Safety

The library guards browser-only operations such as `localStorage`, `window`, and DOM event listeners. Core signal, validation, collection, and query APIs can be imported during SSR. Features that schedule work still follow their documented lifecycle and should be destroyed with their Angular owner or explicit cleanup API.

Guarding browser APIs is not by itself enough for server-side rendering. One Node process serves every request, so any state the library keeps in a module-level variable is shared by every user of that process. Add [`provideSignalPlus()`](#scoping-library-state-providesignalplus) so the query cache, the middleware registry and the transaction and batch contexts belong to the request's injector rather than to the process.

## Exported Types

The package also exports all primary types for strong typing:

- Scoping: `SignalPlusScope`, `SignalPlusScopeOptions`, `PendingTaskRegistry`
- Core: `ReadonlySignalPlus`, `SignalPlus`, `BuilderOptions`, `SignalOptions`, `SignalHistory`, `SignalState`, `Validator`, `Transform`, `ErrorHandler`, `AsyncValidator`
- Developer Experience: `DebugSignalState`, `SpEffectOptions`, `SpEffectController`
- Monitoring: `SpMonitorOptions`, `SignalPerformanceState`
- Forms: `FormTextOptions`, `FormNumberOptions`, `FormGroupOptions`, `FormGroupConfig`, `SignalFormGroup`, `FormGroupValidator`
- Async/Collection: `AsyncStateOptions`, `SignalAsync`, `CollectionOptions`, `SignalCollection`
- Middleware: `MiddlewareContext`, `SignalMiddleware`
- Schema: `SchemaLike`, `SafeParseLike`, `SchemaValidationResult`, `ZodError`, `ZodErrorIssue`, `ZodLike`
- Queries: `QueryKey`, `QueryOptions`, `QueryState`, `QueryResult`, `MutationOptions`, `MutationState`, `MutationResult`, `InfiniteQueryOptions`, `InfiniteQueryResult`
- Errors: `SpErrorCode`, `SpErrorContext`, `SpErrorInfo`
