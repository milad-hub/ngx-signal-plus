# Changelog

All notable changes to `ngx-signal-plus` are documented in this file.

This project follows [Semantic Versioning](https://semver.org/) and is formatted using [Keep a Changelog](https://keepachangelog.com/).

Every version heading below is a release of this package, except the eight named in the next paragraph. Each release is published to [npm](https://www.npmjs.com/package/ngx-signal-plus) after its branch merges to `main`, so the newest heading can briefly precede its own publish.

A few versions were bumped in this repository and never published. Their changes still reached consumers, inside the next release that actually shipped. Eight of them keep a heading below, so that their changes stay easy to find: **3.0.1** and **3.0.2** are included in 3.0.3, and **3.0.4**, **3.0.5**, **3.0.6**, **3.1.0**, **3.1.1** and **3.2.0** in 3.2.1. The others are documented under the release that included them: **2.3.0** is included in 2.4.0, **2.9.1** and **2.9.2** in 2.9.3, and **2.9.4**, **2.9.5**, **2.9.6** and **2.9.7** in 3.0.0. 2.9.4, 2.9.5 and 2.9.7 changed only repository tooling and are not described below, because they altered nothing a consumer can observe.

Versions `1.0.0-beta.0` through `1.2.10` are tagged in git but have no GitHub release page. The entries below — including the combined `1.2.x` heading — are the record for that era; the tags remain for anyone who wants the exact tree.

## [3.3.0]

### Added

- **Angular 22 is supported.** The peer range is now `>=16.0.0 <23.0.0` for `@angular/common` and `@angular/core`. Installing the library in an Angular 22 application used to fail with `ERESOLVE`. The library code is the same as in 3.2.2.

## [3.2.2]

The library code is the same as in 3.2.1.

### Changed

- **Releases are built by GitHub Actions from a tagged commit on `main`**, no longer on the maintainer's computer. The maintainer approves each one on npm before it goes live.
- **The README on npm says what the library stores and sends.** It makes no network requests of its own, and writes to `localStorage` only what you choose to persist. It also says that the project is independent of the libraries it is compared with.

## [3.2.1]

### Fixed

- **A refetch removes properties with a symbol key.** With `structuralSharing`, when the new data lacked such a property and was otherwise equal, `data()` kept the earlier object, including that property. Data parsed from JSON has no symbol keys and was not affected.

## [3.2.0]

### Added

- **`placeholderData` and `structuralSharing` work.** Both options existed but did nothing. `placeholderData` is shown by `data()` while the first load runs and is never cached. With `structuralSharing`, on by default, a refetch that returns equal data keeps the same object, and a partly changed response keeps the parts that did not change.
- **`maxHistory` of `spCollection` and `slowThresholdMs` of `.monitor()` are respected.** `maxHistory` still defaults to 50. `spMonitor.getSlowSignals()` without an argument uses each signal's own threshold, and 16 ms where none is set.
- **Middleware can handle a rollback** with the optional `onRollback` hook. The logger and analytics middleware report it. `spAnalyticsMiddleware(tracker, name)` accepts a name, so two trackers can run side by side.

### Changed

These follow from the fixes below, and an application may notice them:

- `spInfiniteQuery` reloads every loaded page on `refetch()`, and reacts to `invalidateQueries`.
- With the default `staleTime` of 0, `isStale()` of a query is true as soon as its data arrives. It used to stay false, while `getQueryState()` said true.
- Window focus refetches a query only when its data is stale.
- `spDelay` delivers every value, each after its own delay. It used to drop a value when the next one came within the delay, which is what `spDebounceTime` does.
- `form.errors()` shows the validator's own message, where it said `Invalid`.
- `spComputed` shows the computed value from the start, not the one stored by an earlier visit.
- Updating a collection item with an id that another item has is refused and returns `false`.
- `withHistory(0)` keeps no undo steps. It used to keep an unlimited history, as `withHistory()` still does.
- `SignalPlusService.counter()` has no minimum unless you set `min`. It refused negative values, while the documentation said there was no limit.
- `prefetchQuery` sends no request while the cached data is fresh.
- A debounced write still waiting when the last subscriber leaves is applied when its delay ends. It used to be dropped.

### Fixed

- **Closing a component no longer loses the last input.** When the last subscriber left within the debounce delay, the waiting write was cancelled and never stored. `destroy()` still cancels it.
- **A failed transaction no longer leaves its values in `localStorage`.** Rollback restored the signals but not what they had stored, so the failed value came back on the next load. Persisted signals now write once, when the transaction ends, and a rolled-back write is never stored.
- **`undo()` and `redo()` are stored.** They changed the signal but not `localStorage`, so the undone value returned on the next load.
- **Persisted objects with a `value` key are restored whole.** State such as `{ value: 1, label: "one" }` came back as `1`, both on load and from another tab. The stored format is unchanged and existing data still loads.
- **Saved state loads when `localStorage` is full.** Every read first tried a test write, so a full quota made signals, collections and `spStorageManager` start from their defaults while the data was still there. Reads and removals no longer depend on a write, and a persisted write now costs one storage write instead of two and a delete.
- **`markAsPristine()` keeps what the user entered.** It reset every control to its initial value. It now accepts the current values as the new baseline for the group's `isDirty()`. `reset()` still returns to the initial values.
- **Persisted form groups keep complete drafts.** One invalid stored field stopped the restore of every field after it, debounced controls stored their previous value, and a write made through `getControl()` was not stored at all. Fields are now restored one by one, and the group stores every change its controls commit.
- **Submitting a form uses the latest input.** `submit()` and `validate()` ignored text still waiting for its debounce, so a quick submit sent the previous value. They now apply pending input first.
- **Rejected debounced input makes the field invalid.** When a debounced value failed validation, the signal kept its old value and still reported valid, so a form could submit data the user had already replaced. `isValid()`, `validate()` and `errors()` now report the rejection until a write is accepted or the signal is reset. Signals without a debounce still throw from the write, as before.
- **Rollback keeps input typed before the transaction.** Input still waiting for its debounce when a transaction started was lost if the transaction wrote to that signal and failed. It now waits for its debounce again after the rollback, and an earlier rejection is restored with it.
- **A subscriber can write to a debounced signal while it updates.** That second write lost its timer, could not be cancelled, and could set the signal to `null` after `destroy()`.
- **`spForm.email` reports malformed addresses.** A malformed initial address counted as valid, malformed text typed over a valid address left the field valid, and after a reset it could bring an earlier address back. With `debounce`, an empty email field is now invalid, as it already was without one and as the documentation said.
- **Server responses no longer wait for `staleTime`.** In an application using zone.js, Angular treats a pending timer as unfinished work, so the timer behind `staleTime: 5000` held every response back by five seconds. On the server, a query's stale and cache-expiry timers now run outside Angular's zone and do not keep the Node process alive. Staleness and cache expiry work as before.
- **Destroying an injector releases its query cache.** With `provideSignalPlus()`, the query timers of a finished request held its data in memory for up to `cacheTime`, five minutes by default, and the cache's cleanup timer ran forever. Both are now cancelled when the injector is destroyed, along with any waiting query retry. A query request still in flight at that point runs no callbacks, and later writes to that cache are ignored. A client you passed to `setGlobalQueryClient()` is left alone.
- **`Infinity` works for `staleTime`, `cacheTime` and `refetchInterval`.** Browsers fire a timer at once when its delay is above about 24.8 days, so data meant never to go stale went stale immediately, data meant to be kept was dropped, and polling ran without pause. No timer is scheduled for such values now.
- **A callback that throws no longer repeats the request.** An error in `onSuccess` or `onSettled` counted as a failed request, so with `retry: 2` a mutation sent its POST three times and then rolled back an update the server had accepted. Only the request itself is retried now. An error thrown by a callback of `spQuery`, `spMutation` or `spAsync` is logged to the console and does not change the result. The same applies to an observer passed to `Query.subscribe()`, which could also keep other observers from being notified. Query callbacks run after the cache is updated, and not at all for a cancelled query.
- **Overlapping mutations with different input all run.** `mutate(1); mutate(2); mutate(3)` sent only the first, and all three calls resolved with its result. Each now sends its own request, and the mutation's signals follow the latest call. Repeating the latest call with equal input while it is still running shares one request, so a double click still sends once.
- **A mutation that fails before its request settles.** A rejected `onMutate` left `isLoading` true for good and kept the optimistic data. It now rolls back, sets `error` and calls `onError`.
- **`reset()` on a mutation is final.** A request still in flight could write its result over the reset state.
- **Older results no longer replace newer data.** A fetch already in flight overwrote a later `setQueryData` or optimistic update. That fetch is now ignored and the entry is marked stale. While an optimistic update is pending, no fetch result replaces it, and the query fetches again once the last pending update settles. When an optimistic update fails, only its own change is undone; other updates and later writes stay.
- **Invalidating during a fetch is honoured.** The response was stored as fresh and the invalidation was lost, in queries and in `spAsync`. A watched query now fetches once more when the running request ends. `spAsync` does not cache the outdated response, and `refetch()` after `invalidate()` starts a new request.
- **`setQueryData` on a new key no longer blocks the query's own `queryFn`.** A later `spQuery` or `fetchQuery` on that key never called its fetcher, and after an updater function `data()` could become that function. A value written to a new key now counts as fresh for `staleTime`, unless `markStale` is set.
- **Queries follow signals in their key.** Every signal in a key was hashed to the same value, so `createDependentQuery(["profile", userId], ...)` showed the first user's data for every user. The query now moves to the matching cache entry when the signal changes. With a fixed key, data loaded for an earlier dependency value is dropped and fetched again. A dependent query shows no data while a dependency is missing, a late response or retry is never stored under the wrong key, and `initialData` applies only to the first key and dependency values.
- **Queries with a signal for `enabled` stay connected.** Disabling one during a fetch left it loading for good, `refetch()` did not reach `data()`, and enabling it again could attach it to an entry that was no longer in the cache. A disabled query now still shows what is in the cache; it only stops fetching by itself.
- **Exactly one query status is always set.** After a cancelled first load, and while refetching after an error, `isIdle`, `isLoading`, `isSuccess` and `isError` were all false. A cancelled first load is now idle again, and a refetch with data still available reports `isSuccess`.
- **Mutation `data` and `variables` can become empty.** A result of `undefined`, or `null` as input, left the previous values in place.
- **`spAsync` stays `loading` while it waits to retry.**
- **A direct source write is recorded when `distinct()` is on.** Setting the source of `enhance(source).distinct()` changed the value, but skipped history, storage and subscribers.
- **Signals enhanced from a `computed` follow it everywhere.** Only `value` read the source. `isValid()`, `errors()`, `isDirty()`, `pipe()` and subscribers kept using the value from when the signal was built. History, storage and subscribers now follow it too when `build()` runs in an injection context, and a stored value no longer hides the source's value.
- **Async validation reports only the latest value.** A slow check of an earlier value could add its error to the newer one, or to a destroyed signal.
- **A subscriber that writes during an update no longer leaves others behind.** Subscribers later in the list received the new value first and the old one last. They now receive only the newest value. The same applies to a batch opened outside an injection context that writes to signals of a provided scope.
- **Rollback restores every signal when a subscriber opens a transaction.** That second transaction emptied the list being restored, so the remaining signals kept the failed values. Subscribers are now notified once all signals are restored.
- **Async transactions are rejected.** `spTransaction(async () => ...)` ended at the first `await`: later writes were outside the transaction and an error rolled nothing back. It now throws a `TransactionError`. A native `async` callback does not run at all. One compiled to an older form, or a plain function that returns a promise, is rolled back to its state before the call, but the library cannot stop what it still does after its first `await`. Await the work first, then write the signals in the transaction.
- **Persisted signals release their `storage` listener with their component.** Each component instance left one behind for as long as the page was open.
- **Debug values no longer cross server requests.** `spDebug` kept the values of every request in one place, even with `provideSignalPlus()`.
- **Global middleware runs for signals in a provided scope.** Middleware registered at module level was skipped for signals built under `provideSignalPlus()`, although the documentation said it applied. A scope's own middleware with the same name takes its place.
- **Zoneless server rendering can wait for queries.** The page was sent without its query data. Pass Angular's class to the provider, `provideSignalPlus({ pendingTasks: PendingTasks })`, and rendering waits. It is a new option because Angular 16 and 17 do not have that class.
- **Cache expiry waits for `fetchQuery`.** With a short `cacheTime`, destroying the last query on a key removed the entry while a `fetchQuery` call was still waiting, which ended its retries and kept the result out of the cache. The entry now expires after the call has finished.
- **Cancelling a query ends a waiting retry at once.** The retry delay used to run to its end first.
- **Infinite queries use the query cache like other queries.** `invalidateQueries` did nothing to them, `refetch()` dropped every page but the first, and two on one key did not stay in sync. They now share pages and requests, and follow signals in their key. A `null` from `getNextPageParam` ends the list, as `undefined` does. A page that arrives after the pages were replaced is ignored.
- **Query timers no longer keep an application unstable.** In applications with zone.js, the cache clean-up timer ran inside Angular's zone, so `whenStable()` never resolved and service worker registration waited for its timeout. Clean-up, cache-expiry and `staleTime` timers now run outside it. `refetchInterval` still runs inside.
- **Polling starts and resumes reliably.** `refetchInterval` did not start when the first fetch failed, nor for a new subscriber while the data was fresh, and a removed entry could keep polling.
- **`cacheTime` counts from the last use.** It was counted from the last fetch, so a query that had been open for a while could be dropped as soon as its page closed.
- **A rejection that is not an `Error` is converted for `error()` and callbacks.** A rejected string was passed on although the type says `Error`. Objects such as `HttpErrorResponse` stay as they are, also in `spAsync`, and the promise still rejects with the original value.
- **`getQueryState()` returns a copy**, so changing it no longer changes the cache.
- **`spAsync` keeps the newest data.** `reset()` did not cancel the automatic first fetch, `mutate()` was overwritten by an older request, and a `null` result was never cached.
- **Debounced writes are complete.** Several `update()` calls within one delay build on each other instead of the last one winning. A rejected one goes to `onError` instead of also throwing from the timer. On the server they apply at once. A direct write to the source of `enhance()` during the delay is recorded, and `undo()` at the first history entry cancels the waiting input.
- **Debounced writes belong to their transaction.** They landed after it had ended, so they could not roll back. They now land when the block ends, and a rejected one fails the transaction.
- **Collections roll back with a transaction**, including their history and storage.
- **A rollback is complete.** It also restores `previousValue`, and a write that was rejected is no longer listed as modified.
- **`onError` runs once per failure.** It ran up to three times.
- **`Map`, `Set` and class instances are compared and copied correctly.** A changed `Map` or `Set` counted as unchanged, so `distinct()` skipped the write, `isDirty()` stayed false and `spComputed` did not update. Class instances lost their methods, and a value holding a function could not be used at all.
- **`undo()`, `redo()`, `reset()` and updates from other tabs keep the state consistent.** `undo()` left `previousValue` behind. `reset()` still wrote after `destroy()`, lost the history when it failed, and left a restored signal dirty. An update from another tab was missing from history, so `undo()` and `redo()` jumped to wrong values. On an enhanced signal they now go back to the source's value at `build()`, as documented.
- **`initialValue` is protected from edits in place.** Changing an object obtained from `value` also changed what `reset()` restored.
- **A builder can be reused.** Adding a validator, a storage key or a transform to it changed the signals it had already built.
- **`writable` no longer bypasses the signal.** Writes through it are validated, stored and recorded. The `writable` of an `spComputed` value throws `SRC_001`. For a signal enhanced from a writable source, it is still the source itself.
- **Cross-tab updates continue after the last subscriber leaves** and another one arrives.
- **A waiting debounced write is replaced only by a newer value from another tab.** A late notice about an older value, or a `sessionStorage` entry with the same key, used to cancel it.
- **Subscribers are notified exactly once.** One added during an update received that value twice, and a destroyed piped signal kept its subscription.
- **A source that refuses a write is respected.** When the `equal` function of an enhanced signal's source ignored a value, history and subscribers still recorded it.
- **`createSimple` reports invalid options.** It swallowed them and returned a signal without validation or history. It now throws, or calls `onError` and applies the other options.
- **Debug and monitor records are released with their signal**, and a disabled debug label stores no values.
- **`spComputed` is current as soon as its source changes.** It waited for the next effect run. `subscribe()` works outside an injection context and no longer runs again for other signals read in the callback.
- **Signals can be written in an `spEffect` callback and an `spComputed` subscriber on Angular 16 to 18.** The write threw `NG0600`.
- **A debounced `spEffect` stops with its owner.** It still ran once after the owner was destroyed.
- **Collections handle changed ids.** Changing an item's id broke lookups and allowed duplicates, and `updateMany` with one id twice kept only the last change.
- **Collection history is independent of its items.** Editing an item in place, or an object nested in it, changed earlier history entries.
- **`setValue` on a form group applies everything or nothing.** A rejected value left the group half updated. A debounced control now checks such a value at once, so `setValue` throws instead of marking the field invalid after the delay. Input typed into the control itself works as before.
- **Groups that share a control agree on its touched and dirty state.**
- **Types are more precise.** The documented `optimisticUpdate` example compiles, values of nested form groups are inferred, `pipe()` infers its result for up to four operators, and the id arguments of a collection use the type of its `idField` when the item type is inferred.
- **`SpErrorCode` can be imported.** It was in the type definitions but not in the JavaScript, so code that used it passed the type check and then failed to bundle.
- **`spCollection` accepts item types with optional fields**, such as `{ id: number; email?: string }`. They were rejected by the compiler.
- **`spDebounceTime` settles on the latest value.** When the source changed and then returned to its original value within the window, the output kept the value in between.
- **`spForm.number` keeps `initial` when `debounce` is set.** It started as `null`. Without `initial`, a debounced field still starts as `null`.
- **`undefined` in a persisted signal no longer causes an error on every load.** The text `undefined` was stored, which is not valid JSON. The key is now removed and the next load starts from the initial value. The same applies to `spStorageManager.save()`.
- **`.map()` keeps the error handlers of the builder.**
- **`spForm.text` respects `maxLength: 0`.**
- **`spValidators.string.pattern` gives the same answer every time.** With a `g` or `y` flag on the expression, it alternated between true and false.
- **Errors about a `BigInt` or circular value show the original problem.** Formatting the message threw its own error.
- **`asyncErrors` no longer notifies its readers on every write** when there is nothing to report.
- **`spTake` stops reading its source** after the last value it takes.

### Documentation

- The API reference says that the `equals` function of a `QueryKey` is not used: entries are identified by the content of the key.
- `SECURITY.md` lists 3.x as supported and describes `provideSignalPlus()` for server-side rendering.
- The form group example in the API reference saved a password to `localStorage` through `persistKey`. The example no longer persists, and the reference says what `persistKey` stores and when not to use it.
- The reference describes what `withHistory(n)`, `persist()` without a key, `map()`, a numeric `retryDelay`, `spForm.number`, `spFilter` and `spThrottleTime` do in the cases that surprised readers, and when async validators run.
- Code examples in the type documentation that did not compile are corrected, and `undo()`, `redo()` and the storage manager no longer claim to throw.

## [3.1.1]

### Fixed

- **`isIdle` was permanently true.** It was set once when a query was constructed and never written again, so a query reported `data`, `isSuccess` and `isIdle` all at once after a successful fetch. It is now derived from the lifecycle: idle means nothing has been attempted or seeded, and any fetch, any result, or any `initialData` ends it for good.
- **A failed refetch no longer claims success.** `setError` set `isError` without clearing `isSuccess`, so after one success and one failure a query reported both, alongside the stale data. The four status signals — `isIdle`, `isLoading`, `isSuccess`, `isError` — are now mutually exclusive, enforced on every transition rather than at each call site.
- **A query seeded with `initialData` reports a consistent state.** It copied the seed into `data` while leaving `isSuccess` false, `isIdle` true and `isLoading` reachable, so a seeded query claimed it had never succeeded. It now starts as successful and not idle, and stays stale so its first subscription still refetches.
- **The transition to stale reaches observers for cache-only entries.** `getState()` flipped `isStale` inside the getter and skipped `notify()`, so reading a query changed it and subscribers kept reporting the previous value. `getState()` is now pure, and data written straight into the cache through `setQueryData` schedules the same stale transition a fetch does — which also stops such an entry going stale on the previous write's deadline instead of its own.

### Changed

- All query state now moves through one transition function that applies the exclusivity rules and notifies observers. A transition that changes nothing notifies nobody, so no state change is silent and no redundant notification is delivered.

## [3.1.0]

### Added

- `provideSignalPlus()` binds the library's shared state — the query client, the middleware registry, and the transaction and batch contexts — to an environment injector, which under server-side rendering means one per request. `SignalPlusScope` and `SignalPlusScopeOptions` are exported alongside it, and the provider accepts `defaultQueryOptions` for the scope's own `QueryClient`.

### Fixed

- **Library state no longer crosses SSR requests.** All of the above lived in module-level variables. One Node process serves every request, so one user's cached query data was served to the next, a middleware registered while rendering one request applied to all of them, and two concurrent requests shared a single transaction flag — while the package advertised SSR safety. Guarding `localStorage` and `window`, which the library already did, does not address this: the state was shared even when every browser API was correctly avoided.

### Changed

- Resolution is opt-in and backward compatible. Without `provideSignalPlus()` every entry point resolves the same module-level state as before, so callers outside an injection context are unaffected. With it, a call site that can reach an injector uses that injector's scope; everything else uses the fallback.
- A signal captures its scope when `build()` runs, because the write paths that follow have no injection context of their own. This is what lets a transaction opened in one request roll back the signals that request built, and leave another request's signals alone.
- A transaction or batch opened outside an injection context still sees writes to signals built inside one, so mixing the two styles loses no writes.
- `getGlobalQueryClient()` and `setGlobalQueryClient()` keep their names and behavior for existing callers, and now resolve the current scope rather than a process-wide variable. Called outside an injection context they still target the module-level client. They are documented as browser-only; under SSR configure the client through `provideSignalPlus()` instead. They moved to their own module internally, so no import path a consumer uses has changed.
- `spRunMiddleware` and `spRunMiddlewareError` take an optional scope argument, used by the signal write paths to run the middleware registered in the signal's own scope. Existing calls that omit it behave as before.

## [3.0.6]

### Fixed

- **Angular 16 through 18 can use the operators again.** `spMerge`, `spThrottleTime`, `spSkip` and `spTake` wrote signals synchronously inside `effect()`, which throws `NG0600: Writing to signals is not allowed in a computed or an effect by default` on those versions. The writes now run inside `untracked()`, following `spComputed`. The failure was not confined to the four operators: because it threw while the component's effects ran, every one of the consumer smoke application's specs failed on it, including the counter, the form group and the query. The Angular 16 smoke lane now passes 7 of 7 where it previously failed all of them.
- `spDelay` now cancels a pending emission when the injection context is destroyed, through `DestroyRef`, the way `spDebounceTime` already did. A delayed write could previously land after the context that created it was gone.
- `spMerge` no longer returns a permanently frozen signal on the server. It created its effects only when `isBrowser()` was true, so under SSR the merged signal held the first source's initial value forever and no input change ever reached it. It now tracks in both environments.

### Changed

- The Angular 16 smoke lane is a required CI check again. It was allowed to report green with a warning while this defect was known and scheduled; that exemption existed for this fix and ends with it. Both ends of the declared peer range are now gates.
- `spThrottleTime` no longer injects `DestroyRef`. Its cleanup callback assigned `lastRun = 0` to a closure variable that was about to be unreachable, which cancelled nothing — the operator is leading-only and schedules no timer, so a destroyed context leaves no pending work. The no-op was removed rather than replaced, and the operator's documented behavior is unchanged.

### Documentation

- The operators module header and every operator example showed `source.pipe(operator(...))` on a raw Angular signal, which has no `pipe` method, and imported the internal unprefixed names instead of the exported `spMap`, `spFilter` and siblings. These ship to consumers inside `index.d.ts`. All of them now show the real calling convention, `spMap(fn)(source)`, and name which operators require an injection context.

## [3.0.5]

### Fixed

- `spToggle(initial, key)` no longer erases the value it is supposed to restore. It wrote `initial` to the storage key on every construction, before the builder read that key back, so the saved state was destroyed each time the toggle was created and a reload always came up with the initial value. The key is now seeded only when it holds nothing, and the builder's own restore path runs first — so a toggle constructed after `setValue(true)` reports `true`.

### Changed

- **Storage format:** a persisted `spToggle` now writes the plain value (`true`) rather than `{"value":true}`. It previously wrote both, through two competing paths: the builder's own persistence wrote the plain value on every write, and a hand-written `setValue` override then overwrote it with the wrapped shape — but only for `setValue`, so `update`, `reset`, `undo` and `redo` left the plain value in place and the stored shape depended on which method you called. The override is gone and `spToggle` now uses the same format as every other persisted signal. Existing wrapped payloads are still read correctly, so a stored `{"value":true}` restores and is rewritten in the new shape on the next write; only code that parses the storage key itself is affected.

## [3.0.4]

### Fixed

- `enhance(signal)` is now connected to the signal it is given. It read the source once and built an independent signal from that value, so the two were never related again: changes to the source were invisible to the enhanced signal, and writes to the enhanced signal never reached the source. Every feature layered on top — persistence, validation, history — operated on a detached copy. The enhanced signal and a writable source now share one underlying cell, so propagation is immediate in both directions, synchronous, and needs no injection context.
- Transforms and validators run on the enhanced signal's write path before the source is updated, so the source receives the transformed value and never receives one the validators rejected. `reset`, `undo` and `redo` write back the same way.
- A change made to the source between `enhance(signal)` and `.build()` is no longer overwritten. The builder captured the value at `enhance()` time and wrote it back during `build()`, discarding anything the source received in between. A persisted value still takes precedence at build time, and is now written through to the source so the two agree.
- A write made directly to the source now updates the enhanced signal's history, persistence and subscribers, not just its value, when `build()` runs in an injection context. Outside one the two still share a value and reads stay correct, but a direct source write updates only `value`.

### Changed

- **Behavior:** a signal enhanced from a read-only source — a `computed`, or any `Signal` without `set` and `update` — is now read through to that source, so its changes are visible through the enhanced signal. Writing to such a signal throws `SpError` `SRC_001` instead of silently updating a copy the source never sees. Code that wrote to an enhanced `computed` was already not affecting anything; it now says so.

## [3.0.3]

### Fixed

- `spBatch` now coalesces notifications. It set an internal active flag that no write path ever read, so every write inside a batch notified subscribers immediately and a batch behaved exactly like writing the signals one by one. Subscribers are now notified once per signal when the block exits, carrying that signal's final value, in order of first write. Debug recording and async validation are deferred with them, so a batch produces no intermediate reactions — the behavior the documentation has always described.
- Nested `spBatch` calls no longer break the outer batch. A nested call previously cleared the outer batch's state on entry and cleared its active flag on exit, ending the outer batch early. Nested calls now join the outermost batch, which owns the single flush.

### Changed

- Behavior on a failed batch is now defined: `spBatch` does not roll back, so if the block throws, the writes stand and the pending notifications are delivered before the error propagates, leaving no subscriber holding a stale value. A signal destroyed inside a batch delivers nothing, and a subscriber that writes during the flush notifies immediately.
- A write made while the batch is flushing supersedes anything still queued for that signal, so the flush can never follow a newer value with an older one. A batch opened by a subscriber during the flush joins that flush rather than starting a competing one.

## [3.0.2]

### Fixed

- `spTransaction` now rolls back. It never did: rollback only restored signals that had been registered by a prior `spIsInTransaction(signal)` call, and nothing in the library ever made that call, so a failing transaction restored nothing and the documented example silently kept its partial writes. Signals are now tracked automatically as they are written, so the documented usage works with no registration call. Writes through `set`, `setValue`, `update`, `reset`, `undo` and `redo` are all tracked.
- A signal written more than once in a transaction now rolls back to the value it held before the transaction began, rather than to an intermediate value, and is reported once in `spGetModifiedSignals()` in order of first write.
- Rollback no longer re-applies a signal's `transform` to the value it restores. Rollback wrote the saved value back through a path that transformed it again, so restoring a transformed signal produced a value that had been transformed twice and never existed.
- Rollback now restores history and the redo stack alongside the value. Restoring previously appended to history and discarded the redo stack, so undoing a step inside a failed transaction left the signal unable to redo it afterwards.

### Changed

- **Behavior:** `spIsInTransaction(signal)` now reports whether that specific signal has been written during the open transaction. It previously ignored its argument and returned `true` for any signal whenever a transaction was open, while silently registering the signal as a side effect. It is now a pure query: calling it neither registers a signal nor arms rollback. Code that called it to opt a signal into rollback can delete the call — tracking is automatic. Code that used it as "is a transaction open" should call `spIsTransactionActive()`.

## [3.0.1]

### Added

- The MIT license text now ships inside the package as `LICENSE`. `package.json` has declared `"license": "MIT"` since the first release and `ng-package.json` has listed `LICENSE` as an asset, but no such file existed anywhere in the repository, so the asset silently resolved to nothing and every published tarball claimed a license it did not include. The terms are unchanged — this adds the text that was always meant to be there.

## [3.0.0]

### Removed

- **Breaking:** `spSignalPlusComponent` is no longer exported. It was a demo component rendering a `lib-signal-plus` element, and it was the single reason this package could not be used on Angular 16 at all: it compiled to a declaration requiring Angular 17 or newer, and the Angular linker rejects an entire bundle on one such declaration. Removing it is what makes the Angular 16 support claimed below real. Everything it demonstrated is shown in the [examples application](https://github.com/milad-hub/ngx-signal-plus/tree/main/projects/examples), which never used the component. `spSignalPlusService` is unaffected and still exported.

### Fixed

- Angular 16 can now build against this package. It never could: every release since the first declared `>=16.0.0` while shipping a bundle the Angular 16 linker refuses. This is stated plainly rather than as a new restriction, because the support was advertised and never worked.
- Widened the peer range upper bound from `<=21.0.0` to `<22.0.0`. The old bound was a version comparison rather than a major-version range, so it admitted only Angular `21.0.0` exactly and rejected `21.0.1` and every release after it. Installing alongside a current Angular 21 failed with `ERESOLVE`. The library itself was always compatible; only the manifest was wrong.
- Removed the `./core`, `./operators`, `./utils` and `./models` subpath exports from the package manifest. These paths never resolved: they pointed at bundles ng-packagr does not emit, because this library has a single entry point and no secondary entry points were ever built. Importing any of them failed for every consumer on every release that declared them. The nonstandard `esm` export condition went with them.
- Everything the library exports has always been available from the package root, and still is: `import { sp, spMap, spQuery } from 'ngx-signal-plus'`. Nothing was removed from the public API, and no working import changed.

### Changed

- Angular peer dependencies are now `>=16.0.0 <22.0.0` for `@angular/common` and `@angular/core`.

## [2.9.3]

### Fixed

- Prevented stale `spAsync` fetches and retries from writing after `reset()`.
- Evicted expired query-cache entries through the cache and preserved `cacheTime: 0`.
- Evaluated cached-query `enabled` state per observer and kept shared refetch intervals active until the final observer unsubscribes.

## [2.9.0]

### Added

- Idempotent `destroy()` methods on `QueryResult` and `InfiniteQueryResult` for manual cleanup.

### Fixed

- Replaced signal-based query `enabled` polling with Angular effects when an injection context is available.
- Query and infinite-query cleanup now shares the Angular owner lifecycle.

## [2.8.1]

### Fixed

- Prevented cancelled query fetches from overwriting newer query state during cancel/refetch races.
- Centralized pending-debounce cleanup in `SignalBuilder`, including nullable debounced values and reset/undo/redo/destroy paths.
- Improved persisted-data error handling and server-mode/localStorage safety.
- Simplified transaction rollback, collection history restoration, and form-group dirty-state handling without changing their public APIs.

### Changed

- Simplified query and mutation retry loops while preserving retry behavior.
- Expanded focused coverage across core signals, managers, operators, queries, forms, middleware, monitoring, platform utilities, schemas, collections, and transactions.

## [2.8.0]

### Added

- `SignalBuilder.monitor(options)` for builder-level monitoring configuration.
- Runtime monitor integration in built signals so `set`, `setValue`, and `update` record metrics through `spMonitor`.
- Middleware runtime integration in built signals for `set`/`setValue`/`update` paths.
- Middleware error hook execution (`onError`) for validation failures and update callback errors.
- New middleware model types in `models/`: `MiddlewareContext` and `SignalMiddleware`.
- Integration tests covering monitor and middleware runtime behavior in `signal-builder.spec.ts`.

### Changed

- Middleware interfaces/types were moved from utility implementation to `models/` and re-exported through package type exports.
- API and README documentation updated for builder monitoring and runtime middleware execution behavior.

## [2.7.0]

### Added

- `spInfiniteQuery()` and `createInfiniteQuery()` for paginated and infinite-scroll query flows.
- `createDependentQuery()` for dependency-driven query activation.
- `spMonitor` utility for opt-in signal performance metrics (`getHotSignals`, `getSlowSignals`, `exportMetrics`).
- `InfiniteQueryOptions` and `InfiniteQueryResult` public types.
- `SpMonitorOptions` and `SignalPerformanceState` public types.

### Changed

- `spMutation()` now supports first-class optimistic cache updates via `optimisticUpdate` with rollback/invalidation controls.
- API and README documentation updated for query enhancements and monitoring APIs.

## [2.6.0]

### Added

- Developer-experience signal composition helpers: `spCombine`, `spAll`, and `spAny`.
- Debug utilities via `spDebug` with runtime state export and activation controls.
- `SignalBuilder.debug(label)` for opt-in signal update tracking.
- `spEffect()` utility with `condition` and `debounce` options and lifecycle controls (`pause`, `resume`, `destroy`).
- New developer-experience model types: `DebugSignalState`, `SpEffectOptions`, and `SpEffectController`.

### Changed

- Public API surface updated to export new developer-experience utilities and types.
- API/README documentation updated to include the new utilities and usage examples.

## [2.5.0]

### Added

- `ReadonlySignalPlus<T>` type and public export for read-only signal contracts.
- `errors: Signal<string[]>` on `SignalPlus<T>` for consistent synchronous validation error access.
- Support for validator return type `boolean | string` so validators can provide explicit error messages.

### Changed

- `spComputed()` now returns `ReadonlySignalPlus<T>` and no longer exposes mutable APIs (`set`, `setValue`, `update`, `pipe`).
- Refactored core `SignalBuilder` internals by extracting shared logic from `build()` into focused helpers (cloning, history sizing, circular-safe serialization, validation error collection) for maintainability.
- Updated API docs and README notes to align with the latest behavior and typing.

## [2.4.2]

### Added

- Rewritten API reference (`docs/API.md`) to cover the full public API with at least one example per feature.

### Changed

- Refined npm README structure for clearer package onboarding and core capability navigation.
- Updated README comparison section with current ecosystem positioning (Angular native signals, NgRx Signals, TanStack Query Angular, Akita).
- Improved reactive query type documentation comments/examples in `src/lib/reactive-queries/query-types.ts`.
- Expanded npm package keywords for better discoverability.
- Normalized changelog structure and rebuilt historical entries for consistency.

## [2.4.1]

### Added

- Structured error handling system (`SpError`) with error codes, context metadata, and formatting helpers.

### Changed

- Type/export cleanup for package surface consistency.

## [2.4.0]

### Added

- Schema validation utilities for signal workflows (`spSchema` family foundation).
- `spSchemaValidator()` for schema validation with detailed error extraction.
- Improved schema validation ergonomics for integration with external schema libraries.

## [2.2.0]

### Added

- Middleware system for signal operations:
  - `spUseMiddleware()`
  - `spRemoveMiddleware()`
  - `spClearMiddleware()`
  - `spGetMiddlewareCount()`
  - `spLoggerMiddleware()`
  - `spAnalyticsMiddleware()`

## [2.1.0]

### Added

- `spComputed()` for enhanced computed signals with persistence/history/validation options.

## [2.0.2]

### Fixed

- Reactive queries SSR compatibility improvements.
- Mutation cleanup and lifecycle stability fixes.

## [2.0.1]

### Added

- Expanded reactive query/mutation architecture and hooks.
- Query key utilities and core query/mutation type definitions.
- Query cache foundations (`Query`, `QueryCache`) with test coverage.

### Fixed

- Memory-leak and cleanup issues in query/mutation lifecycle.
- SSR safety and deterministic query-key hashing behavior.

## [2.0.0]

### Added

- TanStack Query-style server-state management primitives for Angular Signals.

## [1.6.0]

### Added

- Async validation support in `SignalBuilder` and `spForm`.
- Extended async validator coverage (including unique/custom scenarios).

## [1.5.0]

### Added

- `spCollection` utility for collection CRUD, persistence, and history.

## [1.4.2]

### Added

- `spAsync` utility for asynchronous state management with retry/caching/error handling.
- `AsyncStateOptions` and `SignalAsync` model/type support.

## [1.4.1]

### Changed

- Contributor workflow/docs and formatting consistency updates.

## [1.4.0]

### Added

- `spFormGroup` for aggregated form-control state, validation, and persistence.
- ESLint-based static analysis setup for Angular/TypeScript workflow.

## [1.3.1]

### Changed

- Improved `SignalBuilder` cleanup robustness and repeated-destroy handling.

## [1.3.0]

### Added

- `TransactionError` with richer transaction failure metadata/reporting.

## [1.2.30]

### Changed

- Final patch release in the 1.2.x reliability cycle.

## [1.2.x]

### Added

- Significant hardening of `SignalBuilder` history/debounce/reset/undo/redo behavior.
- Circular-reference safe serialization improvements.
- Additional utility improvements in forms/operators/signal-utils.
- Expanded SSR-related test coverage and cleanup lifecycle tests.

### Fixed

- Race conditions and debounce timing edge cases.
- Operator behavior consistency for null/undefined and empty-array scenarios.
- Persistence safety (`localStorage`) via SSR-safe wrappers.

### Changed

- Performance and memory improvements (history/redo limits, conditional cloning).
- Documentation improvements around cleanup, SSR, and bundle optimization.

## [1.2.0]

### Added

- Transaction and batching utilities with public exports and tests.
- Dedicated transaction model extraction (`transactions.models.ts`).

## [1.1.1]

### Changed

- Documentation and contributing-guide refresh.
- Broader test coverage across core/utils/operators/presets.

## [1.1.0]

### Added

- `enhance()` utility for advanced signal enhancement workflows.
- Form input model definitions and broader public API/type refinement.

## [1.0.1]

### Added

- Tree-shakeable submodule exports and packaging improvements.

### Changed

- Initial release stabilization (versioning/docs/keyword updates).
