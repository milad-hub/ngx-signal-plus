# ngx-signal-plus

[![Angular 16-22](https://img.shields.io/badge/Angular-16--22-dd0031)](https://angular.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-97ca00)](https://github.com/milad-hub/ngx-signal-plus/blob/main/LICENSE)
[![npm version](https://img.shields.io/npm/v/ngx-signal-plus.svg)](https://www.npmjs.com/package/ngx-signal-plus)

Composable utilities for Angular Signals, including validation, persistence, history, collections, and query-style state.

## Key Features

- **Signal utilities** — builders, enhancement, composition, and operators.
- **Validation and schema helpers** — validators, presets, and schema adapters.
- **Persistence and history** — local storage support and undo/redo state history.
- **Forms and form groups** — signal-backed controls and grouped validation.
- **Async state and collections** — loading state and collection CRUD helpers.
- **Reactive queries and mutations** — query, mutation, dependent-query, and infinite-query primitives.
- **Transactions and batching** — coordinated updates and rollback support.
- **Middleware, debugging, and monitoring** — opt-in signal instrumentation and hooks.
- **SSR-safe state scoping** — `provideSignalPlus()` gives each request its own query cache, middleware registry, and transaction context.

## Installation

```bash
npm install ngx-signal-plus
```

The package has a single entry point. Import everything from `ngx-signal-plus`; there are no subpath imports such as `ngx-signal-plus/operators`.

```typescript
import { sp, spMap, spQuery, spFormGroup } from "ngx-signal-plus";
```

## Server-side rendering

The query cache, the middleware registry, and the transaction and batch contexts are shared state. By default they live in module-level variables, which is right in a browser and wrong on a server, where one Node process serves every request. Add `provideSignalPlus()` so each request's injector owns its own:

```typescript
import { bootstrapApplication } from "@angular/platform-browser";
import { provideSignalPlus } from "ngx-signal-plus";

bootstrapApplication(AppComponent, {
  providers: [provideSignalPlus()],
});
```

It is opt-in and nothing breaks without it — every entry point falls back to the module-level state. See the [API documentation](https://github.com/milad-hub/ngx-signal-plus/blob/main/projects/signal-plus/docs/API.md#scoping-library-state-providesignalplus) for how a call site finds its scope.

## Requirements

- Angular peer dependencies: `>=16.0.0 <23.0.0`
- Node.js `>=18.13.0`
- A TypeScript version supported by your Angular version

## Quick Start

```typescript
import { sp } from "ngx-signal-plus";

const count = sp(0).build();

console.log(count.value);
count.setValue(count.value + 1);
```

## Common Examples

```typescript
import { sp } from "ngx-signal-plus";

const preferences = sp({ theme: "system" }).persist("preferences").build();
const quantity = sp(1)
  .validate((value) => value > 0)
  .build();
const editor = sp("").withHistory(20).build();

editor.undo();
```

## Why This Library?

Angular Signals provide the core reactive primitive. This package adds optional, composable utilities when an application needs concerns such as validation, persistence, history, collections, transactions, or query-style state.

## Best Fit

Use `ngx-signal-plus` when your application already uses Angular Signals and needs lightweight utilities without adopting a complete store architecture.

Choose another approach when your team wants the NgRx Signal Store architecture, requires a dedicated server-state solution, or only needs Angular's native signal primitives.

## Core APIs

| Category                              | Purpose                                                                                  | Key APIs                                                                                                                                  |
| ------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Signal creation and enhancement       | Create and extend signal-backed state. `enhance` binds to its source in both directions. | `sp`, `spCounter`, `spToggle`, `spForm`, `spComputed`, `enhance`                                                                          |
| Validation, persistence, and history  | Add constraints, storage, and state history.                                             | `spValidators`, `spSchema`, `spSchemaValidator`, `spHistoryManager`, `spStorageManager`                                                   |
| Forms and form groups                 | Build validated signal-backed form state.                                                | `spForm`, `spFormGroup`                                                                                                                   |
| Async state and collections           | Model async values and mutable collections.                                              | `spAsync`, `spCollection`                                                                                                                 |
| Reactive queries                      | Manage query, mutation, and pagination state.                                            | `spQuery`, `spMutation`, `spInfiniteQuery`, `createQuery`, `createMutation`, `createInfiniteQuery`, `createDependentQuery`, `QueryClient` |
| Transactions and batching             | Coordinate related state updates.                                                        | `spTransaction`, `spBatch`                                                                                                                |
| Middleware, debugging, and monitoring | Add hooks and inspect signal behavior.                                                   | `spUseMiddleware`, `spRemoveMiddleware`, `spLoggerMiddleware`, `spAnalyticsMiddleware`, `spDebug`, `spMonitor`, `spEffect`                |
| Operators and composition             | Transform and combine signal streams.                                                    | `spMap`, `spFilter`, `spDebounceTime`, `spThrottleTime`, `spDelay`, `spDistinctUntilChanged`, `spCombine`, `spAll`, `spAny`               |

See the [API reference](https://github.com/milad-hub/ngx-signal-plus/blob/main/projects/signal-plus/docs/API.md) for the complete public API.

Query results expose an idempotent `destroy()` method for manual cleanup. Signal-based `enabled` values react to changes when the query is created in an Angular injection context; outside one, the initial value is used without polling.

## Comparison

| Tool                       | Primary focus                       | When it may fit better                                                                   |
| -------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------- |
| Angular native signals     | Core reactive primitives            | You only need Angular's built-in signal APIs.                                            |
| NgRx Signals               | Signal Store-based state management | Your application adopts a structured store architecture.                                 |
| TanStack Query for Angular | Server-state fetching and caching   | Server-state lifecycle is the main concern.                                              |
| Akita                      | RxJS store/query architecture       | You maintain an existing Akita application or prefer its store model.                    |
| ngx-signal-plus            | Composable signal utilities         | You want optional signal-focused helpers without adopting a complete store architecture. |

## Documentation

- [API reference](https://github.com/milad-hub/ngx-signal-plus/blob/main/projects/signal-plus/docs/API.md)
- [Examples application](https://github.com/milad-hub/ngx-signal-plus/tree/main/projects/examples)
- [Open examples in StackBlitz](https://stackblitz.com/github/milad-hub/ngx-signal-plus?startScript=start:examples)
- [Repository README](https://github.com/milad-hub/ngx-signal-plus/blob/main/README.md)
- [Contributing guide](https://github.com/milad-hub/ngx-signal-plus/blob/main/projects/signal-plus/CONTRIBUTING.md)
- [Changelog](https://github.com/milad-hub/ngx-signal-plus/blob/main/projects/signal-plus/CHANGELOG.md)
- [Issues](https://github.com/milad-hub/ngx-signal-plus/issues)

## Project Status

The package declares Angular peer dependencies for Angular 16 through 22, and both ends of that range are verified on every change by consumer smoke builds that install the packed tarball into a throwaway application. The npm badge above shows the published version. The repository includes build, test, lint, and formatting scripts. Releases follow [Semantic Versioning](https://semver.org/); see the [changelog](https://github.com/milad-hub/ngx-signal-plus/blob/main/projects/signal-plus/CHANGELOG.md) for documented release history.

## Independence and privacy

This is an independent open-source project. It is not affiliated with or endorsed by Google or the Angular team, NgRx, TanStack, or Akita; those names are used only to describe compatibility and to compare approaches.

The library makes no network requests of its own and collects no data. Queries and mutations run the functions your application passes in. It writes to the browser's `localStorage` only for state you choose to persist, under the key you give it, so do not persist secrets there.

## Deprecation Policy

Deprecated public APIs are marked in JSDoc and announced in the [changelog](https://github.com/milad-hub/ngx-signal-plus/blob/main/projects/signal-plus/CHANGELOG.md). They remain available for at least one MINOR release and are removed only in a MAJOR release.

## License

[MIT](https://github.com/milad-hub/ngx-signal-plus/blob/main/LICENSE) © Milad Jokar

The license text ships inside the published package as `LICENSE`.
