/**
 * Opaque transaction handle passed from a TransactionManager to repository ports
 * without exposing database-specific session types (e.g., Mongoose ClientSession).
 */
export type TransactionSession = unknown;
