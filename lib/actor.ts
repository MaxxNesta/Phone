import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Who is acting, for the record (2026-11-29). A server action wraps its call
 * into the posting engine in asActor(user.id, …), and everything the engine
 * writes inside — a void, the reversals it cascades to, a correction's void
 * and replacement — reads the person from here for document_history.acted_by,
 * without every engine function growing a parameter. Scripts and imports run
 * outside it and record nobody, as before.
 */
const store = new AsyncLocalStorage<string | null>();

export function asActor<T>(userId: string | null | undefined, fn: () => Promise<T>): Promise<T> {
  return store.run(userId ?? null, fn);
}

export function currentActor(): string | null {
  return store.getStore() ?? null;
}
