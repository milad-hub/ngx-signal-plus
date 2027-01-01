/**
 * @fileoverview Core functionality exports for ngx-signal-plus
 * @description Exports essential services for basic usage
 */

// Core services
export { SignalBuilder as spSignalBuilder } from './signal-builder';
export { SignalPlusService as spSignalPlusService } from './signal-plus.service';
export { provideSignalPlus, SignalPlusScope } from './scope';
export type { PendingTaskRegistry, SignalPlusScopeOptions } from './scope';
