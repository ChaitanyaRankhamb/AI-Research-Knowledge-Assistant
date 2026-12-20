import type {
  DatabaseLifecycle,
  TransactionRunner,
} from "../entities/common/persistence";
import type { IChunkStorageRepository } from "../entities/chunk-storage/chunkStorageRepo";
import type { IIdempotencyRecordRepository } from "../entities/idempotency-records/idempotencyRecordRepo";
import type { IOutboxEventRepository } from "../entities/outbox/outboxEventRepo";
import type { IResearchExecutionRepository } from "../entities/research-execution/researchExecutionRepo";
import type { IResearchMessageRepository } from "../entities/research-message/researchMessageRepo";
import type { IResearchPlanVersionRepository } from "../entities/research-plan/researchPlanRepo";
import type { IResearchSessionRepository } from "../entities/research-session/researchSessionRepo";
import type { UserRepository } from "../entities/user/userRepo";
import { mongoChunkStorageRepository } from "./mongo/chunk-storage/chunkStorageModelRepo";
import { mongoIdempotencyRecordRepository } from "./mongo/idempotency-request/idempotencyRequestModelRepo";
import { mongoOutboxEventRepository } from "./mongo/outbox/outboxEventModelRepo";
import {
  startMongoOutboxChangeStream,
  type OutboxChangeStreamHandle,
} from "./mongo/outbox/outboxChangeStream";
import { mongoDatabaseLifecycle } from "./mongo/lifecycle";
import { mongoResearchExecutionRepository } from "./mongo/research-execution/researchExecutionModelRepo";
import { mongoResearchMessageRepository } from "./mongo/research-message/researchMessageModelRepo";
import { mongoResearchPlanVersionRepository } from "./mongo/research-plan/researchPlanVersionModelRepo";
import { mongoResearchSessionRepository } from "./mongo/research-session/researchSessionModelRepo";
import { runMongoTransaction } from "./mongo/transaction";
import { mongoUserRepository } from "./mongo/user/userModelRepo";

// Bind active database adapters, transactions, and lifecycle at one boundary.
export const databaseLifecycle: DatabaseLifecycle = mongoDatabaseLifecycle;

export const connectDatabase = (): Promise<void> =>
  databaseLifecycle.connect();

export const disconnectDatabase = (): Promise<void> =>
  databaseLifecycle.disconnect();

export const runInTransaction: TransactionRunner = runMongoTransaction;

export const userRepo: UserRepository = mongoUserRepository;

export const researchSessionRepo: IResearchSessionRepository =
  mongoResearchSessionRepository;

export const researchPlanVersionRepo: IResearchPlanVersionRepository =
  mongoResearchPlanVersionRepository;

export const researchExecutionRepo: IResearchExecutionRepository =
  mongoResearchExecutionRepository;

export const researchMessageRepo: IResearchMessageRepository =
  mongoResearchMessageRepository;

export const idempotencyRecordRepo: IIdempotencyRecordRepository =
  mongoIdempotencyRecordRepository;

export const outboxEventRepo: IOutboxEventRepository =
  mongoOutboxEventRepository;

export type { OutboxChangeStreamHandle };

export const startOutboxChangeStream = (
  onInsertEventId: (eventId: string) => void,
  onError: (error: unknown) => void,
): OutboxChangeStreamHandle =>
  startMongoOutboxChangeStream(onInsertEventId, onError);

export const chunkStorageRepo: IChunkStorageRepository =
  mongoChunkStorageRepository;
