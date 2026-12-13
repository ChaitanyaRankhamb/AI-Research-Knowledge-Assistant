import type { IChunkStorageRepository } from "../entities/chunk-storage/chunkStorageRepo";
import type { IIdempotencyRecordRepository } from "../entities/idempotency-records/idempotencyRecordRepo";
import type { IResearchExecutionRepository } from "../entities/research-execution/researchExecutionRepo";
import type { IResearchMessageRepository } from "../entities/research-message/researchMessageRepo";
import type { IResearchPlanVersionRepository } from "../entities/research-plan/researchPlanRepo";
import type { IResearchSessionRepository } from "../entities/research-session/researchSessionRepo";
import type { UserRepository } from "../entities/user/userRepo";
import { mongoChunkStorageRepository } from "./mongo/chunk-storage/chunkStorageModelRepo";
import { mongoIdempotencyRecordRepository } from "./mongo/idempotency-request/idempotencyRequestModelRepo";
import { mongoResearchExecutionRepository } from "./mongo/research-execution/researchExecutionModelRepo";
import { mongoResearchMessageRepository } from "./mongo/research-message/researchMessageModelRepo";
import { mongoResearchPlanVersionRepository } from "./mongo/research-plan/researchPlanVersionModelRepo";
import { mongoResearchSessionRepository } from "./mongo/research-session/researchSessionModelRepo";
import { mongoUserRepository } from "./mongo/user/userModelRepo";

// Bind active database adapters to domain repository interfaces at one boundary.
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

export const chunkStorageRepo: IChunkStorageRepository =
  mongoChunkStorageRepository;
