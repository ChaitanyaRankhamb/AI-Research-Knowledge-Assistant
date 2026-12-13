import type { TransactionSession } from "../common/persistence";
import {
  IMessageMetadata,
  IMessageSource,
  MessageRole,
  ResearchMessage,
} from "./researchMessage";
import { PaginationOptions } from "../research-session/researchSessionRepo";

export interface CreateResearchMessageData {
  sessionId: string;
  userId: string;
  sequence: number;
  role: MessageRole;
  content: string;
  sources?: IMessageSource[];
  executionId?: string | null;
  planVersionId?: string | null;
  metadata?: IMessageMetadata | null;
}

/**
 * Interface defining operations for the Research Message Repository.
 */
export interface IResearchMessageRepository {
  createMessage(
    data: CreateResearchMessageData,
    session?: TransactionSession,
  ): Promise<ResearchMessage>;
  findById(
    id: string,
    session?: TransactionSession,
  ): Promise<ResearchMessage | null>;
  findAssistantResponseByExecutionId(
    executionId: string,
    session?: TransactionSession,
  ): Promise<ResearchMessage | null>;
  findUserMessageByExecutionId(
    sessionId: string,
    executionId: string,
    session?: TransactionSession,
  ): Promise<ResearchMessage | null>;
  findBySessionId(
    sessionId: string,
    options?: PaginationOptions,
    session?: TransactionSession,
  ): Promise<ResearchMessage[]>;
  getNextSequence(
    sessionId: string,
    session?: TransactionSession,
  ): Promise<number>;
  countBySessionId(
    sessionId: string,
    session?: TransactionSession,
  ): Promise<number>;
  deleteBySessionId(
    sessionId: string,
    session?: TransactionSession,
  ): Promise<number>;
}
