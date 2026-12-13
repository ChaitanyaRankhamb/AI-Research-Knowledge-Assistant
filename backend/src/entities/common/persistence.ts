/**
 * Opaque transaction handle passed from a TransactionRunner to repository ports
 * without exposing database-specific session types (e.g., Mongoose ClientSession).
 */
export type TransactionSession = unknown;

/**
 * Storage-agnostic transaction boundary abstraction.
 */
export type TransactionRunner = <T>(
  work: (session: TransactionSession) => Promise<T>,
) => Promise<T>;

/**
 * Storage-agnostic database startup and shutdown lifecycle port.
 */
export interface DatabaseLifecycle {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
}
