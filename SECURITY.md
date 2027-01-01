# Security Policy

## Supported versions

Fixes land on the latest released version only. There are no maintenance
branches for older releases.

| Version | Supported |
| ------- | --------- |
| 3.x     | Yes       |
| < 3.0   | No        |

## Reporting a vulnerability

Report privately through GitHub, not in a public issue:

1. Go to the [Security tab](https://github.com/milad-hub/ngx-signal-plus/security)
2. Choose **Report a vulnerability**

That opens a private advisory visible only to you and the maintainer. Please
include the library version, the Angular version, whether the application runs
with server-side rendering, and the smallest reproduction you can manage.

Expect an acknowledgement within a week. If a report is confirmed, the fix and
the advisory are published together.

## Scope

This is a client-side library with no server, no network calls of its own, and
one runtime dependency (`tslib`). The security surface is therefore what the
library can do to an application that installs it, and what untrusted input can
do through the library once it is installed.

Reports that are in scope include:

- State from `localStorage` or a cross-tab `storage` event reaching application
  state in a way the application cannot defend against. Persisted payloads are
  parsed and restored by the signal builder, `spCollection`, and `spFormGroup`.
- Data from one server-side rendered request becoming visible to another in an
  application that uses `provideSignalPlus()`, which gives each request its own
  query cache, middleware registry, debug records, and transaction context.
- Validation that can be bypassed in a way that lets invalid state through a
  documented guard, including asynchronous validators.
- Disclosure of application state or storage keys through diagnostics that run
  in production builds.
- Vulnerabilities in any third-party code bundled into the published package.

Out of scope:

- Shared state under server-side rendering without `provideSignalPlus()`. The
  library then keeps that state in module-level variables, which every request
  of the process shares. This is documented, and the provider is the fix.
- Vulnerabilities in build and test tooling that never reaches a consuming
  application — Angular CLI, Karma, ESLint, Prettier, `ng-packagr` and their
  dependency trees. These are tracked through Dependabot instead.
- Storing sensitive data in `localStorage` through the persistence helpers.
  Browser storage is readable by any script on the origin; the persistence
  features are documented for non-sensitive state and are not an encryption
  boundary.
- Denial of service caused by deliberately pathological input from the
  application's own code, such as unbounded history sizes or deeply nested
  values passed to a signal.

## Known weaknesses

The signal builder and `spCollection` restore persisted payloads without
checking them first. A restored signal reports `isValid()` as false when its
validators reject the value, but still holds it; a collection checks nothing.
Treat restored values as untrusted input. A report that this exists is welcome
but will be closed as already known; a report that demonstrates a concrete
exploitation path beyond it is valuable.
