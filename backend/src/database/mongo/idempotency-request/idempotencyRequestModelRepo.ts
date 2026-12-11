import { ClientSession, Types } from "mongoose";
import { AppError } from "../../../Error/appError";
import {
  IdempotencyRequestModel,
  type IdempotencyOperationType,
  type IIdempotencyRequest,
} from "./idempotencyRequestModel";

export interface CreateIdempotencyRequestParams {
  idempotencyKey: string;
  userId: string;
  sessionId?: string;
  operation: IdempotencyOperationType;
  requestHash: string;
  executionId: string;
}

export class MongoIdempotencyRequestRepository {
  async findByScope(
    params: {
      idempotencyKey: string;
      userId: string;
      sessionId?: string;
      operation: IdempotencyOperationType;
    },
    session?: ClientSession,
  ): Promise<IIdempotencyRequest | null> {
    if (!Types.ObjectId.isValid(params.userId)) {
      return null;
    }

    return IdempotencyRequestModel.findOne({
      userId: new Types.ObjectId(params.userId),
      sessionId: params.sessionId ?? null,
      operation: params.operation,
      idempotencyKey: params.idempotencyKey,
    })
      .session(session ?? null)
      .exec();
  }

  /**
   * Inserts an IdempotencyRequest record bound to its executionId within the
   * caller's MongoDB transaction. Concurrent duplicates hit MongoDB error 11000
   * and roll back cleanly.
   */
  async createRecord(
    params: CreateIdempotencyRequestParams,
    session?: ClientSession,
  ): Promise<IIdempotencyRequest> {
    if (!Types.ObjectId.isValid(params.userId)) {
      throw new AppError("Invalid user ID for idempotency request.", 400);
    }

    const [created] = await IdempotencyRequestModel.create(
      [
        {
          idempotencyKey: params.idempotencyKey,
          userId: new Types.ObjectId(params.userId),
          sessionId: params.sessionId ?? null,
          operation: params.operation,
          requestHash: params.requestHash,
          executionId: params.executionId,
        },
      ],
      session ? { session } : undefined,
    );

    return created;
  }

  // Deletes idempotency records associated with a session or its executions.
  async deleteBySessionOrExecutions(
    sessionId: string,
    executionIds: string[],
    session?: ClientSession,
  ): Promise<number> {
    const conditions: Record<string, unknown>[] = [{ sessionId }];
    if (executionIds.length > 0) {
      conditions.push({ executionId: { $in: executionIds } });
    }

    const result = await IdempotencyRequestModel.deleteMany(
      { $or: conditions },
      { session },
    ).exec();
    return result.deletedCount;
  }

  // Rejects reuse of an idempotency key with a different payload.
  public assertMatchingPayload(
    record: IIdempotencyRequest,
    requestHash: string,
  ): void {
    if (record.requestHash !== requestHash) {
      throw new AppError(
        "Idempotency-Key was already used with a different request payload.",
        409,
      );
    }
  }
}

export const idempotencyRequestRepository =
  new MongoIdempotencyRequestRepository();
