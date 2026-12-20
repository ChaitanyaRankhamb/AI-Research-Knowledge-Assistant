import type { TransactionSession } from "../common/persistence";
import {
  GeneratedNameStatus,
  ResearchSession,
  ResearchStatus,
} from "./researchSession";

export interface CreateResearchSessionData {
  userId: string;
  title: string;
  generatedName?: string | null;
  generatedNameStatus?: GeneratedNameStatus;
  generatedNameError?: string | null;
  customTitle?: string | null;
  initialQuery: string;
  status?: ResearchStatus;
  currentPlanVersion?: number;
  pendingPlanVersionId?: string | null;
  activePlanVersionId?: string | null;
  messageCount?: number;
}

export interface ResearchSessionFilter {
  userId?: string;
  status?: ResearchStatus;
  search?: string;
}

export interface PaginationOptions {
  limit?: number;
  skip?: number;
  page?: number;
  sortOrder?: "asc" | "desc";
}

/**
 * Interface defining operations for the Research Session Repository.
 * Abstracted to support Domain Driven Design and easy swapping or extending of storage layers.
 */
export interface IResearchSessionRepository {
  isValidId(id: string): boolean;
  createSession(
    data: CreateResearchSessionData,
    session?: TransactionSession,
  ): Promise<ResearchSession>;
  updateSession(
    session: ResearchSession,
    dbSession?: TransactionSession,
  ): Promise<ResearchSession>;
  setGeneratedNameStatus(
    id: string,
    status: "pending" | "processing" | "failed",
    error?: string | null,
    session?: TransactionSession,
  ): Promise<boolean>;
  saveGeneratedName(id: string, name: string): Promise<boolean>;
  findById(
    id: string,
    session?: TransactionSession,
  ): Promise<ResearchSession | null>;
  findByUserId(
    userId: string,
    filter?: ResearchSessionFilter,
    pagination?: PaginationOptions,
    session?: TransactionSession,
  ): Promise<{ sessions: ResearchSession[]; total: number }>;
  deleteSession(id: string, session?: TransactionSession): Promise<boolean>;
  countByUserId(userId: string, session?: TransactionSession): Promise<number>;
}
