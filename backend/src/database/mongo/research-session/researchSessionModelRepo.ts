import { ClientSession, Types } from "mongoose";
import type { TransactionSession } from "../../../entities/common/persistence";
import { ResearchSession } from "../../../entities/research-session/researchSession";
import { ResearchSessionId } from "../../../entities/research-session/researchSessionId";
import {
  CreateResearchSessionData,
  IResearchSessionRepository,
  PaginationOptions,
  ResearchSessionFilter,
} from "../../../entities/research-session/researchSessionRepo";
import { UserId } from "../../../entities/user/userId";
import { AppError } from "../../../Error/appError";
import {
  IResearchSession,
  ResearchSessionModel,
} from "./researchSessionModel";

/**
 * Maps a Mongoose ResearchSession document to a pure domain ResearchSession entity.
 */
function docToSession(doc: IResearchSession): ResearchSession {
  return new ResearchSession(
    new ResearchSessionId(doc._id.toString()),
    new UserId(doc.userId.toString()),
    doc.title,
    doc.initialQuery,
    doc.status,
    doc.currentPlanVersion,
    doc.pendingPlanVersionId ? doc.pendingPlanVersionId.toString() : null,
    doc.activePlanVersionId ? doc.activePlanVersionId.toString() : null,
    doc.messageCount,
    doc.completedAt,
    doc.createdAt,
    doc.updatedAt,
    doc.generatedName ?? null,
    doc.customTitle ?? null,
    doc.generatedNameStatus ?? "not_requested",
    doc.generatedNameError ?? null,
  );
}

/**
 * MongoDB Mongoose implementation of the ResearchSession repository.
 * Supports CRUD, pagination, and user-filtered retrieval for ChatGPT-style history.
 */
export class MongoResearchSessionRepository
  implements IResearchSessionRepository
{
  isValidId(id: string): boolean {
    return Types.ObjectId.isValid(id);
  }

  /**
   * Creates a new Research Session document in MongoDB.
   */
  async createSession(
    data: CreateResearchSessionData,
    session?: TransactionSession,
  ): Promise<ResearchSession> {
    if (!Types.ObjectId.isValid(data.userId)) {
      throw new AppError("Invalid user ID for research session.", 400);
    }
    if (
      data.pendingPlanVersionId &&
      !Types.ObjectId.isValid(data.pendingPlanVersionId)
    ) {
      throw new AppError("Invalid pending plan version ID.", 400);
    }
    if (
      data.activePlanVersionId &&
      !Types.ObjectId.isValid(data.activePlanVersionId)
    ) {
      throw new AppError("Invalid active plan version ID.", 400);
    }

    const clientSession = session as ClientSession | undefined;
    const doc = new ResearchSessionModel({
      userId: new Types.ObjectId(data.userId),
      title: data.title,
      generatedName: data.generatedName ?? null,
      generatedNameStatus: data.generatedNameStatus ?? "not_requested",
      generatedNameError: data.generatedNameError ?? null,
      customTitle: data.customTitle ?? null,
      initialQuery: data.initialQuery,
      status: data.status ?? "planning",
      currentPlanVersion: data.currentPlanVersion ?? 0,
      pendingPlanVersionId: data.pendingPlanVersionId
        ? new Types.ObjectId(data.pendingPlanVersionId)
        : null,
      activePlanVersionId: data.activePlanVersionId
        ? new Types.ObjectId(data.activePlanVersionId)
        : null,
      messageCount: data.messageCount ?? 0,
    });

    await doc.save({ session: clientSession });
    return docToSession(doc);
  }

  /**
   * Persists changes to an existing Research Session domain entity.
   */
  async updateSession(
    session: ResearchSession,
    dbSession?: TransactionSession,
  ): Promise<ResearchSession> {
    const id = session.id.toString();
    if (!Types.ObjectId.isValid(id)) {
      throw new AppError("Research session not found", 404);
    }
    const pendingPlanVersionId = session.getPendingPlanVersionId();
    if (pendingPlanVersionId && !Types.ObjectId.isValid(pendingPlanVersionId)) {
      throw new AppError("Invalid pending plan version ID.", 400);
    }
    const activePlanVersionId = session.getActivePlanVersionId();
    if (activePlanVersionId && !Types.ObjectId.isValid(activePlanVersionId)) {
      throw new AppError("Invalid active plan version ID.", 400);
    }

    const clientSession = dbSession as ClientSession | undefined;
    // Do not overwrite generatedName* fields here; they are managed atomically
    // by setGeneratedNameStatus and saveGeneratedName to prevent race-condition resets.
    const doc = await ResearchSessionModel.findByIdAndUpdate(
      id,
      {
        title: session.getTitle(),
        customTitle: session.getCustomTitle(),
        status: session.getStatus(),
        currentPlanVersion: session.getCurrentPlanVersion(),
        pendingPlanVersionId: pendingPlanVersionId
          ? new Types.ObjectId(pendingPlanVersionId)
          : null,
        activePlanVersionId: activePlanVersionId
          ? new Types.ObjectId(activePlanVersionId)
          : null,
        messageCount: session.getMessageCount(),
        completedAt: session.getCompletedAt() ?? null,
      },
      { returnDocument: "after", session: clientSession },
    );

    if (!doc) {
      throw new AppError("Research session not found", 404);
    }

    return docToSession(doc);
  }

  async setGeneratedNameStatus(
    id: string,
    status: "pending" | "processing" | "failed",
    error: string | null = null,
    session?: TransactionSession,
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) return false;
    const clientSession = session as ClientSession | undefined;
    const result = await ResearchSessionModel.updateOne(
      { _id: new Types.ObjectId(id) },
      { $set: { generatedNameStatus: status, generatedNameError: error } },
    )
      .session(clientSession ?? null)
      .exec();
    return result.matchedCount === 1;
  }

  async saveGeneratedName(id: string, name: string): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) return false;
    const result = await ResearchSessionModel.updateOne(
      {
        _id: new Types.ObjectId(id),
        generatedNameStatus: { $in: ["pending", "processing"] },
        generatedName: null,
      },
      {
        $set: {
          generatedName: name,
          generatedNameStatus: "completed",
          generatedNameError: null,
        },
      },
    ).exec();
    return result.modifiedCount === 1;
  }

  /**
   * Finds a research session by ID.
   */
  async findById(
    id: string,
    session?: TransactionSession,
  ): Promise<ResearchSession | null> {
    if (!Types.ObjectId.isValid(id)) return null;

    const clientSession = session as ClientSession | undefined;
    const doc = await ResearchSessionModel.findById(id).session(
      clientSession ?? null,
    );
    return doc ? docToSession(doc) : null;
  }

  /**
   * Queries sessions belonging to a specific user with filtering and pagination.
   * Useful for ChatGPT-style chat history listing.
   */
  async findByUserId(
    userId: string,
    filter?: ResearchSessionFilter,
    pagination?: PaginationOptions,
    session?: TransactionSession,
  ): Promise<{ sessions: ResearchSession[]; total: number }> {
    if (!Types.ObjectId.isValid(userId)) {
      return { sessions: [], total: 0 };
    }

    const clientSession = session as ClientSession | undefined;
    const query: Record<string, unknown> = {
      userId: new Types.ObjectId(userId),
    };

    if (filter?.status) {
      query.status = filter.status;
    }

    if (filter?.search) {
      const escapedSearch = filter.search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      query.$or = [
        { title: { $regex: escapedSearch, $options: "i" } },
        { customTitle: { $regex: escapedSearch, $options: "i" } },
        { generatedName: { $regex: escapedSearch, $options: "i" } },
        { initialQuery: { $regex: escapedSearch, $options: "i" } },
      ];
    }

    const limit = pagination?.limit ?? 50;
    const skip =
      pagination?.skip ??
      (pagination?.page ? (pagination.page - 1) * limit : 0);
    const sortOrder = pagination?.sortOrder === "asc" ? 1 : -1;

    const [docs, total] = await Promise.all([
      ResearchSessionModel.find(query)
        .sort({ updatedAt: sortOrder })
        .skip(skip)
        .limit(limit)
        .session(clientSession ?? null),
      ResearchSessionModel.countDocuments(query, { session: clientSession }),
    ]);

    return {
      sessions: docs.map(docToSession),
      total,
    };
  }

  /**
   * Deletes a research session by ID.
   */
  async deleteSession(
    id: string,
    session?: TransactionSession,
  ): Promise<boolean> {
    if (!Types.ObjectId.isValid(id)) return false;

    const clientSession = session as ClientSession | undefined;
    const result = await ResearchSessionModel.findByIdAndDelete(id, {
      session: clientSession,
    });
    return Boolean(result);
  }

  /**
   * Counts the total number of sessions for a user.
   */
  async countByUserId(
    userId: string,
    session?: TransactionSession,
  ): Promise<number> {
    if (!Types.ObjectId.isValid(userId)) return 0;

    const clientSession = session as ClientSession | undefined;
    return ResearchSessionModel.countDocuments(
      { userId: new Types.ObjectId(userId) },
      { session: clientSession },
    );
  }
}

export const mongoResearchSessionRepository = new MongoResearchSessionRepository();
