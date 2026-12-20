import type { TransactionSession } from "../common/persistence";
import type {
  ResearchExecution,
  ResearchExecutionError,
  ResearchExecutionEvent,
  ResearchExecutionEventName,
  ResearchExecutionInput,
  ResearchExecutionStatus,
  ResearchExecutionStep,
  ResearchExecutionStepData,
} from "./researchExecution";

export interface CreateResearchExecutionData {
  executionId: string;
  requestId: string;
  sessionId: string;
  input?: ResearchExecutionInput;
}

/**
 * Port interface decoupling workflow execution tracking, leases, and retries
 * from MongoDB / Mongoose.
 */
export interface IResearchExecutionRepository {
  findByExecutionId(
    executionId: string,
    session?: TransactionSession,
  ): Promise<ResearchExecution | null>;
  findByRequestId(
    requestId: string,
    session?: TransactionSession,
  ): Promise<ResearchExecution | null>;
  findBySessionAndPlanVersion(
    sessionId: string,
    planVersionId: string,
    session?: TransactionSession,
  ): Promise<ResearchExecution | null>;
  createOrFind(
    data: CreateResearchExecutionData,
    session?: TransactionSession,
  ): Promise<ResearchExecution>;
  setPlanVersion(
    executionId: string,
    planVersionId: string,
    session?: TransactionSession,
  ): Promise<void>;
  updateInput(
    executionId: string,
    input: ResearchExecutionInput,
    session?: TransactionSession,
  ): Promise<void>;
  prepareRetry(
    executionId: string,
    session?: TransactionSession,
  ): Promise<number>;
  findExecutionIdsBySessionId(
    sessionId: string,
    session?: TransactionSession,
  ): Promise<string[]>;
  deleteBySessionId(
    sessionId: string,
    session?: TransactionSession,
  ): Promise<number>;
  setExecutionStatus(
    executionId: string,
    status: ResearchExecutionStatus,
    error?: ResearchExecutionError | null,
    session?: TransactionSession,
  ): Promise<void>;
  skipPendingEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
  ): Promise<void>;
  skipPendingEvents(executionId: string): Promise<void>;
  getEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    session?: TransactionSession,
  ): Promise<ResearchExecutionEvent | null>;
  claimEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    workerId: string,
  ): Promise<"claimed" | "completed" | "busy">;
  heartbeatEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    workerId: string,
  ): Promise<boolean>;
  completeEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    workerId: string,
    resultValue: Record<string, unknown>,
  ): Promise<void>;
  failEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    workerId: string,
    error: ResearchExecutionError,
  ): Promise<void>;
  ensureSteps(
    executionId: string,
    steps: ResearchExecutionStepData[],
    eventId?: ResearchExecutionEventName,
    session?: TransactionSession,
  ): Promise<void>;
  getSteps(
    executionId: string,
    eventId?: ResearchExecutionEventName,
    session?: TransactionSession,
  ): Promise<ResearchExecutionStep[]>;
  claimStep(
    executionId: string,
    stepId: string,
    workerId: string,
    eventId?: ResearchExecutionEventName,
  ): Promise<boolean>;
  heartbeatStep(
    executionId: string,
    stepId: string,
    workerId: string,
    eventId?: ResearchExecutionEventName,
  ): Promise<boolean>;
  completeStep(
    executionId: string,
    stepId: string,
    workerId: string,
    resultData: {
      result: string;
      outputSnippet: string;
      searchResults?: ResearchExecutionStep["searchResults"];
    },
    eventId?: ResearchExecutionEventName,
    session?: TransactionSession,
  ): Promise<void>;
  failStep(
    executionId: string,
    stepId: string,
    workerId: string,
    error: ResearchExecutionError,
    eventId?: ResearchExecutionEventName,
  ): Promise<void>;
}
