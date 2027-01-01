import { computed, signal } from '@angular/core';
import {
  CollectionOptions,
  SignalCollection,
} from '../models/collection.model';
import { HistoryManager } from '../managers/history-manager';
import { _resolveScope } from '../core/scope';
import {
  SignalHistory,
  SignalPlus,
  SignalTransactionSnapshot,
} from '../models/signal-plus.model';
import { safeLocalStorageGet, safeLocalStorageSet } from './platform';
import {
  _deferTransactionPersistence,
  _trackTransactionWrite,
} from './transactions';
import { cloneValue } from './values';

type CollectionSnapshot<T> = Pick<SignalTransactionSnapshot<T[]>, 'value'> & {
  collectionHistory?: SignalHistory<T[]>;
};

export function spCollection<T extends object, K extends keyof T = keyof T>(
  options: CollectionOptions<T, K>,
): SignalCollection<T, K> {
  const idField = options.idField;
  const persistKey = options.persist;
  const withHistory = options.withHistory ?? false;

  let itemsMap = new Map<T[K], T>();
  let itemsArray: T[] = [];

  function initializeItems(initialItems: T[]) {
    itemsMap = new Map();
    itemsArray = [];
    for (const item of initialItems) {
      const id = item[idField];
      if (!itemsMap.has(id)) {
        const itemCopy = { ...item } as T;
        itemsMap.set(id, itemCopy);
        itemsArray.push(itemCopy);
      }
    }
  }

  if (persistKey) {
    const stored = safeLocalStorageGet(persistKey);
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as T[];
        if (Array.isArray(parsed)) {
          initializeItems(parsed);
        } else {
          initializeItems(options.initialValue ?? []);
        }
      } catch {
        initializeItems(options.initialValue ?? []);
      }
    } else {
      initializeItems(options.initialValue ?? []);
    }
  } else {
    initializeItems(options.initialValue ?? []);
  }

  const valueSignal = signal<T[]>(itemsArray);
  let historyManager: HistoryManager<T[]> | null = null;

  if (withHistory) {
    historyManager = new HistoryManager(
      cloneValue(itemsArray),
      options.maxHistory,
    );
  }

  const participant = {
    _scope: _resolveScope(),
    get value() {
      return itemsArray;
    },
    _getTransactionSnapshot: (): CollectionSnapshot<T> => ({
      value: itemsArray,
      collectionHistory: historyManager?.save(),
    }),
    _restoreTransactionSnapshot: ({
      value,
      collectionHistory,
    }: CollectionSnapshot<T>) => {
      itemsArray = value;
      indexItems();
      if (collectionHistory) {
        historyManager?.restore(collectionHistory);
      }
      valueSignal.set([...itemsArray]);
    },
  } as unknown as SignalPlus<T[]>;

  function indexItems(): void {
    itemsMap = new Map(itemsArray.map((item) => [item[idField], item]));
  }

  function writeStorage(): void {
    safeLocalStorageSet(persistKey!, JSON.stringify(itemsArray));
  }

  function saveToStorage(): void {
    if (
      persistKey &&
      !_deferTransactionPersistence(participant, writeStorage)
    ) {
      writeStorage();
    }
  }

  function updateValue(newArray: T[]) {
    _trackTransactionWrite(participant, newArray);
    historyManager?.push(cloneValue(newArray));
    itemsArray = newArray;
    indexItems();
    valueSignal.set([...itemsArray]);
    saveToStorage();
  }

  function addItem(item: T): void {
    const id = item[idField];
    if (itemsMap.has(id)) {
      return;
    }
    updateValue([...itemsArray, { ...item } as T]);
  }

  function addManyItems(newItems: T[]): void {
    const toAdd: T[] = [];
    const ids = new Set(itemsMap.keys());
    for (const item of newItems) {
      const id = item[idField];
      if (!ids.has(id)) {
        ids.add(id);
        toAdd.push({ ...item } as T);
      }
    }
    if (toAdd.length > 0) {
      updateValue([...itemsArray, ...toAdd]);
    }
  }

  function updateItem(id: T[K], changes: Partial<T>): boolean {
    return updateManyItems([{ id, changes }]) > 0;
  }

  function updateManyItems(
    updates: { id: T[K]; changes: Partial<T> }[],
  ): number {
    const newArray = [...itemsArray];
    const positions = new Map(
      itemsArray.map((item, index) => [item[idField], index]),
    );
    let updatedCount = 0;

    for (const { id, changes } of updates) {
      const position = positions.get(id);
      if (position === undefined) {
        continue;
      }
      const updated = { ...newArray[position], ...changes };
      const occupied = positions.get(updated[idField]);
      if (occupied !== undefined && occupied !== position) {
        continue;
      }
      newArray[position] = updated;
      positions.delete(id);
      positions.set(updated[idField], position);
      updatedCount++;
    }

    if (updatedCount > 0) {
      updateValue(newArray);
    }

    return updatedCount;
  }

  function removeItem(id: T[K]): boolean {
    return removeManyItems([id]) > 0;
  }

  function removeManyItems(ids: T[K][]): number {
    const idsSet = new Set(ids);
    const newArray = itemsArray.filter((item) => !idsSet.has(item[idField]));
    const removedCount = itemsArray.length - newArray.length;
    if (removedCount > 0) {
      updateValue(newArray);
    }
    return removedCount;
  }

  function clearItems(): void {
    updateValue([]);
  }

  function findItemById(id: T[K]): T | undefined {
    return itemsMap.get(id);
  }

  function filterItems(predicate: (item: T) => boolean): T[] {
    return itemsArray.filter(predicate);
  }

  function findItem(predicate: (item: T) => boolean): T | undefined {
    return itemsArray.find(predicate);
  }

  function someItems(predicate: (item: T) => boolean): boolean {
    return itemsArray.some(predicate);
  }

  function everyItem(predicate: (item: T) => boolean): boolean {
    return itemsArray.every(predicate);
  }

  function sortItems(compareFn?: (a: T, b: T) => number): T[] {
    return [...itemsArray].sort(compareFn);
  }

  function mapItems<U>(fn: (item: T, index: number) => U): U[] {
    return itemsArray.map(fn);
  }

  function reduceItems<U>(
    fn: (acc: U, item: T, index: number) => U,
    initialValue: U,
  ): U {
    return itemsArray.reduce(fn, initialValue);
  }

  function undoOperation(): boolean {
    if (!historyManager || !historyManager.canUndo) {
      return false;
    }
    _trackTransactionWrite(participant, itemsArray);
    const previous = historyManager.undo() as T[];
    initializeItems(cloneValue(previous));
    valueSignal.set([...itemsArray]);
    saveToStorage();
    return true;
  }

  function redoOperation(): boolean {
    if (!historyManager || !historyManager.canRedo) {
      return false;
    }
    _trackTransactionWrite(participant, itemsArray);
    const next = historyManager.redo() as T[];
    initializeItems(cloneValue(next));
    valueSignal.set([...itemsArray]);
    saveToStorage();
    return true;
  }

  function canUndoOperation(): boolean {
    return historyManager?.canUndo ?? false;
  }

  function canRedoOperation(): boolean {
    return historyManager?.canRedo ?? false;
  }

  return {
    value: computed(() => valueSignal()),
    count: computed(() => valueSignal().length),
    isEmpty: computed(() => valueSignal().length === 0),

    add: addItem,
    addMany: addManyItems,
    update: updateItem,
    updateMany: updateManyItems,
    remove: removeItem,
    removeMany: removeManyItems,
    clear: clearItems,

    findById: findItemById,
    filter: filterItems,
    find: findItem,
    some: someItems,
    every: everyItem,

    sort: sortItems,
    map: mapItems,
    reduce: reduceItems,

    undo: undoOperation,
    redo: redoOperation,
    canUndo: canUndoOperation,
    canRedo: canRedoOperation,
  };
}
