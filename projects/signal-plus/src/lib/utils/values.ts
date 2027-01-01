const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null;

const isPlain = (value: object): boolean => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isNative = (value: object): boolean =>
  value instanceof Date ||
  value instanceof RegExp ||
  value instanceof ArrayBuffer ||
  ArrayBuffer.isView(value);

export function cloneValue<T>(
  value: T,
  copies = new Map<object, unknown>(),
): T {
  if (!isObject(value)) {
    return value;
  }
  if (copies.has(value)) {
    return copies.get(value) as T;
  }

  const clone = (part: unknown): unknown => cloneValue(part, copies);

  if (Array.isArray(value)) {
    const copy: unknown[] = new Array(value.length);
    copies.set(value, copy);
    value.forEach((item, index) => (copy[index] = clone(item)));
    return copy as T;
  }
  if (isPlain(value)) {
    const copy = Object.create(Object.getPrototypeOf(value));
    copies.set(value, copy);
    Reflect.ownKeys(value)
      .filter((key) => Object.prototype.propertyIsEnumerable.call(value, key))
      .forEach((key) =>
        Object.defineProperty(copy, key, {
          value: clone(Reflect.get(value, key)),
          configurable: true,
          enumerable: true,
          writable: true,
        }),
      );
    return copy;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype === Map.prototype) {
    const copy = new Map<unknown, unknown>();
    copies.set(value, copy);
    (value as unknown as Map<unknown, unknown>).forEach((item, key) =>
      copy.set(clone(key), clone(item)),
    );
    return copy as T;
  }
  if (prototype === Set.prototype) {
    const copy = new Set<unknown>();
    copies.set(value, copy);
    (value as unknown as Set<unknown>).forEach((item) => copy.add(clone(item)));
    return copy as T;
  }
  return isNative(value) ? structuredClone(value) : value;
}

export function isEqual(
  a: unknown,
  b: unknown,
  compared = new Map<object, object>(),
): boolean {
  if (a === b || (a !== a && b !== b)) {
    return true;
  }
  if (!isObject(a) || !isObject(b)) {
    return false;
  }
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) {
    return false;
  }
  if (compared.get(a) === b) {
    return true;
  }
  compared.set(a, b);

  const matches = (left: unknown, right: unknown): boolean =>
    isEqual(left, right, compared);

  if (Array.isArray(a)) {
    const other = b as unknown[];
    return (
      a.length === other.length &&
      a.every((item, index) => matches(item, other[index]))
    );
  }
  if (a instanceof Map) {
    const other = b as Map<unknown, unknown>;
    return (
      a.size === other.size && matches([...a.entries()], [...other.entries()])
    );
  }
  if (a instanceof Set) {
    const other = b as Set<unknown>;
    return a.size === other.size && matches([...a], [...other]);
  }
  if (a instanceof Date) {
    return matches(a.getTime(), (b as Date).getTime());
  }
  if (a instanceof RegExp) {
    return String(a) === String(b);
  }
  if (a instanceof ArrayBuffer) {
    return matches(new Uint8Array(a), new Uint8Array(b as ArrayBuffer));
  }
  if (ArrayBuffer.isView(a)) {
    const bytes = ({ buffer, byteOffset, byteLength }: ArrayBufferView) =>
      Array.from(new Uint8Array(buffer, byteOffset, byteLength));
    return matches(bytes(a), bytes(b as ArrayBufferView));
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const isOpaque = keys.size === 0 && !isPlain(a);
  if (isOpaque) {
    return (
      typeof left['toJSON'] === 'function' &&
      JSON.stringify(a) === JSON.stringify(b)
    );
  }
  return [...keys].every((key) => matches(left[key], right[key]));
}

export function shareStructure<T>(previous: unknown, next: T): T {
  const visited = new Set<object>();
  let isTree = true;

  const share = (before: unknown, after: unknown): unknown => {
    if (
      Object.is(before, after) ||
      !isObject(before) ||
      !isObject(after) ||
      Object.getPrototypeOf(before) !== Object.getPrototypeOf(after) ||
      !(Array.isArray(after) || isPlain(after))
    ) {
      return after;
    }
    if (visited.has(after)) {
      isTree = false;
    }
    if (!isTree) {
      return after;
    }
    visited.add(after);

    const left = before as Record<string, unknown>;
    const right = after as Record<string, unknown>;
    const copy = (
      Array.isArray(after)
        ? [...after]
        : Object.setPrototypeOf({ ...after }, Object.getPrototypeOf(after))
    ) as Record<string, unknown>;
    const keys = Object.keys(right);
    let isUnchanged =
      keys.length === Object.keys(left).length &&
      [left, right].every(
        (part) => Object.getOwnPropertySymbols(part).length === 0,
      );

    for (const key of keys) {
      const isKnown = Object.prototype.hasOwnProperty.call(left, key);
      const value = isKnown ? share(left[key], right[key]) : right[key];
      Object.defineProperty(copy, key, {
        value,
        configurable: true,
        enumerable: true,
        writable: true,
      });
      isUnchanged &&= isKnown && Object.is(value, left[key]);
    }
    return isUnchanged ? before : copy;
  };

  const shared = share(previous, next);
  return isTree ? (shared as T) : next;
}

export function toError(reason: unknown): Error {
  return isObject(reason) ? (reason as Error) : new Error(String(reason));
}
