import { AppError } from "../../Error/appError";
import { UserId } from "../user/userId";
import { IdempotencyRecordId } from "./idempotencyRecordId";

export type IdempotencyOperationType =
  | "generate_plan"
  | "edit_plan"
  | "approve_plan"
  | "auto";

/**
 * Storage-agnostic conflict error thrown when an idempotency key already exists
 * for the same user, session, and operation scope.
 */
export class DuplicateIdempotencyRecordError extends Error {
  constructor(message = "Idempotency record already exists for this scope.") {
    super(message);
    this.name = "DuplicateIdempotencyRecordError";
  }
}

/**
 * Domain entity representing an idempotent research API request bound to an execution.
 */
export class IdempotencyRecord {
  constructor(
    public readonly id: IdempotencyRecordId,
    public readonly idempotencyKey: string,
    public readonly userId: UserId,
    public readonly sessionId: string | null,
    public readonly operation: IdempotencyOperationType,
    public readonly requestHash: string,
    public readonly executionId: string,
    public readonly createdAt: Date = new Date(),
    public readonly updatedAt: Date = new Date(),
  ) {}

  // ==========================================
  // Getters
  // ==========================================

  public getId(): IdempotencyRecordId {
    return this.id;
  }

  public getIdempotencyKey(): string {
    return this.idempotencyKey;
  }

  public getUserId(): UserId {
    return this.userId;
  }

  public getSessionId(): string | null {
    return this.sessionId;
  }

  public getOperation(): IdempotencyOperationType {
    return this.operation;
  }

  public getRequestHash(): string {
    return this.requestHash;
  }

  public getExecutionId(): string {
    return this.executionId;
  }

  public getCreatedAt(): Date {
    return this.createdAt;
  }

  public getUpdatedAt(): Date {
    return this.updatedAt;
  }

  // ==========================================
  // Domain Rules
  // ==========================================

  public matchesPayload(requestHash: string): boolean {
    return this.requestHash === requestHash;
  }

  /**
   * Ensures an existing idempotency key is not reused with a modified payload.
   */
  public assertMatchingPayload(requestHash: string): void {
    if (!this.matchesPayload(requestHash)) {
      throw new AppError(
        "Idempotency-Key was already used with a different request payload.",
        409,
      );
    }
  }
}
