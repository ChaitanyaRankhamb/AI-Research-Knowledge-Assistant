import type { TransactionSession } from "../common/persistence";
import type {
  IdempotencyOperationType,
  IdempotencyRecord,
} from "./idempotencyRecord";

export interface FindIdempotencyRecordScope {
  idempotencyKey: string;
  userId: string;
  sessionId?: string;
  operation: IdempotencyOperationType;
}

export interface CreateIdempotencyRecordData {
  idempotencyKey: string;
  userId: string;
  sessionId?: string;
  operation: IdempotencyOperationType;
  requestHash: string;
  executionId: string;
}

/**
 * Repository port decoupling idempotency record persistence from any specific database.
 */
export interface IIdempotencyRecordRepository {
  findByScope(
    scope: FindIdempotencyRecordScope,
    session?: TransactionSession,
  ): Promise<IdempotencyRecord | null>;
  createRecord(
    data: CreateIdempotencyRecordData,
    session?: TransactionSession,
  ): Promise<IdempotencyRecord>;
  deleteBySessionOrExecutions(
    sessionId: string,
    executionIds: string[],
    session?: TransactionSession,
  ): Promise<number>;
}
