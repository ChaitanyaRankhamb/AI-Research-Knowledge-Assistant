import { ClientSession, Types } from "mongoose";
import type { TransactionSession } from "../../../entities/common/persistence";
import {
  createInitialResearchExecutionEvents,
  type ResearchExecution,
  type ResearchExecutionError,
  type ResearchExecutionEvent,
  type ResearchExecutionEventName,
  type ResearchExecutionStepData,
  type ResearchExecutionStatus,
  type ResearchExecutionStep,
  type ResearchExecutionInput,
} from "../../../entities/research-execution/researchExecution";
import type {
  CreateResearchExecutionData,
  IResearchExecutionRepository,
} from "../../../entities/research-execution/researchExecutionRepo";
import {
  IResearchExecution,
  ResearchExecutionModel,
} from "./researchExecutionModel";

const EVENT_LEASE_MS = 2 * 60 * 1000;
const STEP_LEASE_MS = 2 * 60 * 1000;

export type { CreateResearchExecutionData };

// Maps a Mongoose ResearchExecution document to a plain DB-agnostic domain record.
function docToExecution(doc: IResearchExecution): ResearchExecution {
  return {
    executionId: doc.executionId,
    requestId: doc.requestId,
    sessionId: doc.sessionId.toString(),
    planVersionId: doc.planVersionId ? doc.planVersionId.toString() : null,
    input: doc.input,
    status: doc.status,
    retryCount: doc.retryCount,
    error: doc.error ?? null,
    events: (doc.events ?? []).map((event) => ({
      eventId: event.eventId,
      name: event.name,
      status: event.status,
      attemptCount: event.attemptCount,
      startedAt: event.startedAt ?? null,
      completedAt: event.completedAt ?? null,
      result: event.result ?? null,
      error: event.error ?? null,
      leaseOwner: event.leaseOwner ?? null,
      leaseExpiresAt: event.leaseExpiresAt ?? null,
      heartbeatAt: event.heartbeatAt ?? null,
      steps: (event.steps ?? []).map((step) => ({
        stepId: step.stepId,
        title: step.title,
        description: step.description,
        dependsOn: [...(step.dependsOn ?? [])],
        status: step.status,
        attemptCount: step.attemptCount,
        startedAt: step.startedAt ?? null,
        completedAt: step.completedAt ?? null,
        result: step.result,
        outputSnippet: step.outputSnippet,
        searchResults: [...(step.searchResults ?? [])],
        error: step.error ?? null,
        idempotencyKey: step.idempotencyKey,
        leaseOwner: step.leaseOwner ?? null,
        leaseExpiresAt: step.leaseExpiresAt ?? null,
        heartbeatAt: step.heartbeatAt ?? null,
      })),
    })),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export class MongoResearchExecutionRepository
  implements IResearchExecutionRepository
{
  async findByExecutionId(
    executionId: string,
    session?: TransactionSession,
  ): Promise<ResearchExecution | null> {
    const clientSession = session as ClientSession | undefined;
    const doc = await ResearchExecutionModel.findOne({ executionId })
      .session(clientSession ?? null)
      .exec();
    return doc ? docToExecution(doc) : null;
  }

  async findByRequestId(
    requestId: string,
    session?: TransactionSession,
  ): Promise<ResearchExecution | null> {
    const clientSession = session as ClientSession | undefined;
    const doc = await ResearchExecutionModel.findOne({ requestId })
      .session(clientSession ?? null)
      .exec();
    return doc ? docToExecution(doc) : null;
  }

  async findBySessionAndPlanVersion(
    sessionId: string,
    planVersionId: string,
    session?: TransactionSession,
  ): Promise<ResearchExecution | null> {
    if (!Types.ObjectId.isValid(sessionId) || !Types.ObjectId.isValid(planVersionId)) {
      return null;
    }

    const clientSession = session as ClientSession | undefined;
    const doc = await ResearchExecutionModel.findOne({
      sessionId: new Types.ObjectId(sessionId),
      planVersionId: new Types.ObjectId(planVersionId),
    })
      .session(clientSession ?? null)
      .exec();
    return doc ? docToExecution(doc) : null;
  }

  async createOrFind(
    data: CreateResearchExecutionData,
    session?: TransactionSession,
  ): Promise<ResearchExecution> {
    if (!Types.ObjectId.isValid(data.sessionId)) {
      throw new Error("Cannot create research execution for an invalid session ID.");
    }

    const clientSession = session as ClientSession | undefined;
    let execution: ResearchExecution | null = null;
    try {
      const doc = await ResearchExecutionModel.findOneAndUpdate(
        { requestId: data.requestId },
        {
          $setOnInsert: {
            executionId: data.executionId,
            requestId: data.requestId,
            sessionId: new Types.ObjectId(data.sessionId),
            planVersionId: null,
            input: data.input ?? {
              planApprovalStatus: "awaiting_approval",
              phase: "plan",
              conversationHistory: [],
            },
            status: "pending",
            retryCount: 0,
            error: null,
            events: createInitialResearchExecutionEvents(),
          },
        },
        {
          returnDocument: "after",
          upsert: true,
          setDefaultsOnInsert: true,
          session: clientSession,
        },
      ).exec();
      execution = doc ? docToExecution(doc) : null;
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === 11000
      ) {
        execution = await this.findByRequestId(data.requestId, session);
        if (!execution) throw error;
      } else {
        throw error;
      }
    }

    if (!execution) {
      throw new Error("Research execution could not be created or loaded.");
    }
    if (execution.sessionId !== data.sessionId) {
      throw new Error("Request ID is already associated with another session.");
    }

    return execution;
  }

  async setPlanVersion(
    executionId: string,
    planVersionId: string,
    session?: TransactionSession,
  ): Promise<void> {
    if (!Types.ObjectId.isValid(planVersionId)) {
      throw new Error("Cannot associate research execution with an invalid plan version ID.");
    }

    const clientSession = session as ClientSession | undefined;
    const result = await ResearchExecutionModel.updateOne(
      { executionId },
      { $set: { planVersionId: new Types.ObjectId(planVersionId) } },
    ).session(clientSession ?? null).exec();
    this.requireMatched(result.matchedCount, executionId);
  }

  async updateInput(
    executionId: string,
    input: ResearchExecutionInput,
    session?: TransactionSession,
  ): Promise<void> {
    const clientSession = session as ClientSession | undefined;
    const result = await ResearchExecutionModel.updateOne(
      { executionId },
      { $set: { input } },
      { runValidators: true, session: clientSession },
    ).exec();
    this.requireMatched(result.matchedCount, executionId);
  }

  async prepareRetry(
    executionId: string,
    session?: TransactionSession,
  ): Promise<number> {
    const clientSession = session as ClientSession | undefined;
    const execution = await ResearchExecutionModel.findOneAndUpdate(
      { executionId, status: "failed" },
      {
        $inc: { retryCount: 1 },
        $set: { status: "pending", error: null },
      },
      { returnDocument: "after", session: clientSession },
    ).exec();
    if (!execution) {
      throw new Error(
        `Research execution "${executionId}" is not in a retryable failed state.`,
      );
    }
    return execution.retryCount;
  }

  async findExecutionIdsBySessionId(
    sessionId: string,
    session?: TransactionSession,
  ): Promise<string[]> {
    if (!Types.ObjectId.isValid(sessionId)) return [];
    const clientSession = session as ClientSession | undefined;
    const docs = await ResearchExecutionModel.find(
      { sessionId: new Types.ObjectId(sessionId) },
      { executionId: 1 },
    )
      .session(clientSession ?? null)
      .lean()
      .exec();
    return docs.map((doc) => doc.executionId);
  }

  async deleteBySessionId(
    sessionId: string,
    session?: TransactionSession,
  ): Promise<number> {
    if (!Types.ObjectId.isValid(sessionId)) return 0;
    const clientSession = session as ClientSession | undefined;
    const result = await ResearchExecutionModel.deleteMany(
      { sessionId: new Types.ObjectId(sessionId) },
      { session: clientSession },
    ).exec();
    return result.deletedCount;
  }

  async setExecutionStatus(
    executionId: string,
    status: ResearchExecutionStatus,
    error: ResearchExecutionError | null = null,
    session?: TransactionSession,
  ): Promise<void> {
    const clientSession = session as ClientSession | undefined;
    const result = await ResearchExecutionModel.updateOne(
      { executionId },
      { $set: { status, error } },
    ).session(clientSession ?? null).exec();
    this.requireMatched(result.matchedCount, executionId);
  }

  async skipPendingEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
  ): Promise<void> {
    await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: { $elemMatch: { eventId, status: "pending" } },
      },
      {
        $set: {
          "events.$[event].status": "skipped",
          "events.$[event].completedAt": new Date(),
        },
      },
      { arrayFilters: [{ "event.eventId": eventId, "event.status": "pending" }] },
    ).exec();
  }

  async skipPendingEvents(executionId: string): Promise<void> {
    await ResearchExecutionModel.updateOne(
      { executionId },
      {
        $set: {
          "events.$[event].status": "skipped",
          "events.$[event].completedAt": new Date(),
        },
      },
      { arrayFilters: [{ "event.status": "pending" }] },
    ).exec();
  }

  async getEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    session?: TransactionSession,
  ): Promise<ResearchExecutionEvent | null> {
    const execution = await this.findByExecutionId(executionId, session);
    return execution?.events.find((event) => event.eventId === eventId) ?? null;
  }

  async claimEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    workerId: string,
  ): Promise<"claimed" | "completed" | "busy"> {
    const current = await this.getEvent(executionId, eventId);
    if (!current) {
      throw new Error(`Research execution event "${eventId}" was not found.`);
    }
    if (current.status === "completed") return "completed";

    const now = new Date();
    const result = await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: {
          $elemMatch: {
            eventId,
            $or: [
              { status: { $in: ["pending", "failed", "skipped"] } },
              {
                status: "processing",
                leaseExpiresAt: { $lte: now },
              },
            ],
          },
        },
      },
      {
        $set: {
          "events.$[event].status": "processing",
          "events.$[event].leaseOwner": workerId,
          "events.$[event].leaseExpiresAt": new Date(
            now.getTime() + EVENT_LEASE_MS,
          ),
          "events.$[event].heartbeatAt": now,
          "events.$[event].completedAt": null,
          "events.$[event].error": null,
        },
        $inc: { "events.$[event].attemptCount": 1 },
        $currentDate: { "events.$[event].startedAt": true },
      },
      { arrayFilters: [{ "event.eventId": eventId }] },
    ).exec();

    if (result.modifiedCount === 1) return "claimed";

    const latest = await this.getEvent(executionId, eventId);
    return latest?.status === "completed" ? "completed" : "busy";
  }

  async heartbeatEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    workerId: string,
  ): Promise<boolean> {
    const now = new Date();
    const result = await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: { $elemMatch: { eventId, status: "processing", leaseOwner: workerId } },
      },
      {
        $set: {
          "events.$[event].heartbeatAt": now,
          "events.$[event].leaseExpiresAt": new Date(
            now.getTime() + EVENT_LEASE_MS,
          ),
        },
      },
      { arrayFilters: [{ "event.eventId": eventId, "event.leaseOwner": workerId }] },
    ).exec();
    return result.modifiedCount === 1;
  }

  async completeEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    workerId: string,
    resultValue: Record<string, unknown>,
  ): Promise<void> {
    const result = await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: { $elemMatch: { eventId, status: "processing", leaseOwner: workerId } },
      },
      {
        $set: {
          "events.$[event].status": "completed",
          "events.$[event].result": resultValue,
          "events.$[event].completedAt": new Date(),
          "events.$[event].error": null,
          "events.$[event].leaseOwner": null,
          "events.$[event].leaseExpiresAt": null,
        },
      },
      { arrayFilters: [{ "event.eventId": eventId, "event.leaseOwner": workerId }] },
    ).exec();
    this.requireMatched(result.modifiedCount, executionId, eventId);
  }

  async failEvent(
    executionId: string,
    eventId: ResearchExecutionEventName,
    workerId: string,
    error: ResearchExecutionError,
  ): Promise<void> {
    const result = await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: { $elemMatch: { eventId, status: "processing", leaseOwner: workerId } },
      },
      {
        $set: {
          "events.$[event].status": "failed",
          "events.$[event].error": error,
          "events.$[event].completedAt": new Date(),
          "events.$[event].leaseOwner": null,
          "events.$[event].leaseExpiresAt": null,
        },
      },
      { arrayFilters: [{ "event.eventId": eventId, "event.leaseOwner": workerId }] },
    ).exec();
    this.requireMatched(result.modifiedCount, executionId, eventId);
  }

  async ensureSteps(
    executionId: string,
    steps: ResearchExecutionStepData[],
    eventId: ResearchExecutionEventName = "executeConcurrentResearchStepsNode",
    session?: TransactionSession,
  ): Promise<void> {
    const clientSession = session as ClientSession | undefined;
    const event = await this.getEvent(executionId, eventId, session);
    if (!event) {
      throw new Error(`Research execution event "${eventId}" was not found.`);
    }

    const existingIds = new Set((event.steps ?? []).map((step) => step.stepId));
    const missingSteps = steps
      .filter((step) => !existingIds.has(step.id))
      .map((step) => ({
        stepId: step.id,
        title: step.title,
        description: step.description ?? "",
        dependsOn: step.dependsOn ?? [],
        status: "pending" as const,
        attemptCount: 0,
        startedAt: null,
        completedAt: null,
        result: undefined,
        outputSnippet: undefined,
        searchResults: [],
        error: null,
        idempotencyKey: `${executionId}:${eventId}:${step.id}`,
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
      }));

    if (missingSteps.length > 0) {
      await ResearchExecutionModel.updateOne(
        { executionId, "events.eventId": eventId },
        {
          $push: {
            "events.$.steps": { $each: missingSteps },
          },
        },
        { session: clientSession },
      ).exec();
    }
  }

  async getSteps(
    executionId: string,
    eventId: ResearchExecutionEventName = "executeConcurrentResearchStepsNode",
    session?: TransactionSession,
  ): Promise<ResearchExecutionStep[]> {
    const event = await this.getEvent(executionId, eventId, session);
    return event?.steps ?? [];
  }

  async claimStep(
    executionId: string,
    stepId: string,
    workerId: string,
    eventId: ResearchExecutionEventName = "executeConcurrentResearchStepsNode",
  ): Promise<boolean> {
    const now = new Date();
    const result = await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: {
          $elemMatch: {
            eventId,
            steps: {
              $elemMatch: {
                stepId,
                $or: [
                  { status: { $in: ["pending", "failed"] } },
                  { status: "processing", leaseExpiresAt: { $lte: now } },
                ],
              },
            },
          },
        },
      },
      {
        $set: {
          "events.$[event].steps.$[step].status": "processing",
          "events.$[event].steps.$[step].leaseOwner": workerId,
          "events.$[event].steps.$[step].leaseExpiresAt": new Date(
            now.getTime() + STEP_LEASE_MS,
          ),
          "events.$[event].steps.$[step].heartbeatAt": now,
          "events.$[event].steps.$[step].completedAt": null,
          "events.$[event].steps.$[step].error": null,
        },
        $inc: { "events.$[event].steps.$[step].attemptCount": 1 },
        $currentDate: {
          "events.$[event].steps.$[step].startedAt": true,
        },
      },
      {
        arrayFilters: [
          { "event.eventId": eventId },
          {
            $and: [
              { "step.stepId": stepId },
              {
                $or: [
                  { "step.status": { $in: ["pending", "failed"] } },
                  {
                    $and: [
                      { "step.status": "processing" },
                      { "step.leaseExpiresAt": { $lte: now } },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ).exec();
    return result.modifiedCount === 1;
  }

  async heartbeatStep(
    executionId: string,
    stepId: string,
    workerId: string,
    eventId: ResearchExecutionEventName = "executeConcurrentResearchStepsNode",
  ): Promise<boolean> {
    const now = new Date();
    const result = await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: {
          $elemMatch: {
            eventId,
            steps: { $elemMatch: { stepId, status: "processing", leaseOwner: workerId } },
          },
        },
      },
      {
        $set: {
          "events.$[event].steps.$[step].heartbeatAt": now,
          "events.$[event].steps.$[step].leaseExpiresAt": new Date(
            now.getTime() + STEP_LEASE_MS,
          ),
        },
      },
      {
        arrayFilters: [
          { "event.eventId": eventId },
          { "step.stepId": stepId, "step.leaseOwner": workerId },
        ],
      },
    ).exec();
    return result.modifiedCount === 1;
  }

  async completeStep(
    executionId: string,
    stepId: string,
    workerId: string,
    resultData: {
      result: string;
      outputSnippet: string;
      searchResults?: ResearchExecutionStep["searchResults"];
    },
    eventId: ResearchExecutionEventName = "executeConcurrentResearchStepsNode",
    session?: TransactionSession,
  ): Promise<void> {
    const clientSession = session as ClientSession | undefined;
    const result = await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: {
          $elemMatch: {
            eventId,
            steps: { $elemMatch: { stepId, status: "processing", leaseOwner: workerId } },
          },
        },
      },
      {
        $set: {
          "events.$[event].steps.$[step].status": "completed",
          "events.$[event].steps.$[step].result": resultData.result,
          "events.$[event].steps.$[step].outputSnippet": resultData.outputSnippet,
          "events.$[event].steps.$[step].searchResults":
            resultData.searchResults ?? [],
          "events.$[event].steps.$[step].completedAt": new Date(),
          "events.$[event].steps.$[step].error": null,
          "events.$[event].steps.$[step].leaseOwner": null,
          "events.$[event].steps.$[step].leaseExpiresAt": null,
        },
      },
      {
        arrayFilters: [
          { "event.eventId": eventId },
          { "step.stepId": stepId, "step.leaseOwner": workerId },
        ],
        session: clientSession,
      },
    ).exec();
    this.requireMatched(result.modifiedCount, executionId, stepId);
  }

  async failStep(
    executionId: string,
    stepId: string,
    workerId: string,
    error: ResearchExecutionError,
    eventId: ResearchExecutionEventName = "executeConcurrentResearchStepsNode",
  ): Promise<void> {
    const result = await ResearchExecutionModel.updateOne(
      {
        executionId,
        events: {
          $elemMatch: {
            eventId,
            steps: { $elemMatch: { stepId, status: "processing", leaseOwner: workerId } },
          },
        },
      },
      {
        $set: {
          "events.$[event].steps.$[step].status": "failed",
          "events.$[event].steps.$[step].error": error,
          "events.$[event].steps.$[step].completedAt": new Date(),
          "events.$[event].steps.$[step].leaseOwner": null,
          "events.$[event].steps.$[step].leaseExpiresAt": null,
        },
      },
      {
        arrayFilters: [
          { "event.eventId": eventId },
          { "step.stepId": stepId, "step.leaseOwner": workerId },
        ],
      },
    ).exec();
    this.requireMatched(result.modifiedCount, executionId, stepId);
  }

  private requireMatched(
    modifiedCount: number,
    executionId: string,
    itemId?: string,
  ): void {
    if (modifiedCount !== 1) {
      throw new Error(
        `Research execution update lost its conditional match (${executionId}${itemId ? `, ${itemId}` : ""}).`,
      );
    }
  }
}

export const mongoResearchExecutionRepository =
  new MongoResearchExecutionRepository();
