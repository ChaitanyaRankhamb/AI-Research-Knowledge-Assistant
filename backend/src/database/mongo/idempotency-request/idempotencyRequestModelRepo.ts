import { ClientSession, Types } from "mongoose";
import type { TransactionSession } from "../../../entities/common/persistence";
import {
  DuplicateIdempotencyRecordError,
  IdempotencyRecord,
} from "../../../entities/idempotency-records/idempotencyRecord";
import { IdempotencyRecordId } from "../../../entities/idempotency-records/idempotencyRecordId";
import type {
  CreateIdempotencyRecordData,
  FindIdempotencyRecordScope,
  IIdempotencyRecordRepository,
} from "../../../entities/idempotency-records/idempotencyRecordRepo";
import { UserId } from "../../../entities/user/userId";
import { AppError } from "../../../Error/appError";
import {
  IdempotencyRequestModel,
  type IIdempotencyRequest,
} from "./idempotencyRequestModel";

/**
 * Maps a Mongoose IdempotencyRequest document to a DB-agnostic IdempotencyRecord entity.
 */
function docToIdempotencyRecord(doc: IIdempotencyRequest): IdempotencyRecord {
  return new IdempotencyRecord(
    new IdempotencyRecordId(doc._id.toString()),
    doc.idempotencyKey,
    new UserId(doc.userId.toString()),
    doc.sessionId ?? null,
    doc.operation,
    doc.requestHash,
    doc.executionId,
    doc.createdAt,
    doc.updatedAt,
  );
}

/**
 * MongoDB Mongoose adapter implementing IIdempotencyRecordRepository.
 */
export class MongoIdempotencyRecordRepository
  implements IIdempotencyRecordRepository
{
  async findByScope(
    scope: FindIdempotencyRecordScope,
    session?: TransactionSession,
  ): Promise<IdempotencyRecord | null> {
    if (!Types.ObjectId.isValid(scope.userId)) {
      return null;
    }

    const clientSession = session as ClientSession | undefined;
    const doc = await IdempotencyRequestModel.findOne({
      userId: new Types.ObjectId(scope.userId),
      sessionId: scope.sessionId ?? null,
      operation: scope.operation,
      idempotencyKey: scope.idempotencyKey,
    })
      .session(clientSession ?? null)
      .exec();

    return doc ? docToIdempotencyRecord(doc) : null;
  }

  /**
   * Inserts an idempotency record bound to its executionId within the caller's
   * transaction and translates MongoDB duplicate-key conflicts into a domain error.
   */
  async createRecord(
    data: CreateIdempotencyRecordData,
    session?: TransactionSession,
  ): Promise<IdempotencyRecord> {
    if (!Types.ObjectId.isValid(data.userId)) {
      throw new AppError("Invalid user ID for idempotency request.", 400);
    }

    const clientSession = session as ClientSession | undefined;

    try {
      const [created] = await IdempotencyRequestModel.create(
        [
          {
            idempotencyKey: data.idempotencyKey,
            userId: new Types.ObjectId(data.userId),
            sessionId: data.sessionId ?? null,
            operation: data.operation,
            requestHash: data.requestHash,
            executionId: data.executionId,
          },
        ],
        clientSession ? { session: clientSession } : undefined,
      );

      return docToIdempotencyRecord(created);
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === 11000
      ) {
        throw new DuplicateIdempotencyRecordError();
      }
      throw error;
    }
  }

  /**
   * Deletes idempotency records associated with a session or its executions.
   */
  async deleteBySessionOrExecutions(
    sessionId: string,
    executionIds: string[],
    session?: TransactionSession,
  ): Promise<number> {
    const conditions: Record<string, unknown>[] = [];
    if (sessionId.trim()) {
      conditions.push({ sessionId });
    }
    if (executionIds.length > 0) {
      conditions.push({ executionId: { $in: executionIds } });
    }
    if (conditions.length === 0) {
      return 0;
    }

    const clientSession = session as ClientSession | undefined;
    const result = await IdempotencyRequestModel.deleteMany(
      { $or: conditions },
      { session: clientSession },
    ).exec();
    return result.deletedCount;
  }
}

export const mongoIdempotencyRecordRepository =
  new MongoIdempotencyRecordRepository();
