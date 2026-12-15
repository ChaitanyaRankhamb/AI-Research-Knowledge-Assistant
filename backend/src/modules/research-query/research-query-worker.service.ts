
import { randomUUID } from "node:crypto";
import { documentLoader } from "./langchain/document-loader";
import { buildDeterministicPointId } from "./langchain/vector-store";
import { researchGraphWorkflow } from "./langgraph/research-graph";
import {
  LARGE_DOCUMENT_THRESHOLD_BYTES,
  type DocumentLoaderPort,
  type ResearchDocumentFile,
  type ResearchWorkflowRunnerPort,
} from "./research-query.ports";
import type {
  ChatMessage,
  PlanApprovalStatus,
  ResearchPlanStep,
} from "./research-state";
import type {
  ResearchConditionContext,
  ResearchConditionHandler,
} from "./conditions/condition-context";
import handleQueryOnly from "./conditions/condition-1-query-only";
import handleSmallDocument from "./conditions/condition-2-small-document";
import handleSmallPastedText from "./conditions/condition-3-small-pasted-text";
import handleLargeDocument from "./conditions/condition-4-large-document";
import handleLargePastedText from "./conditions/condition-5-large-pasted-text";
import handleDocumentAndPastedText from "./conditions/condition-6-document-and-pasted-text";
import { researchExecutionRepo } from "../../database";
import type { IResearchExecutionRepository } from "../../entities/research-execution/researchExecutionRepo";
import type { ResearchSession } from "../../entities/research-session/researchSession";
import type { ResearchExecution } from "../../entities/research-execution/researchExecution";
import { AppError } from "../../Error/appError";
import {
  researchQueryFormatService,
  type ResearchQueryFormatService,
} from "./research-query-format.service";
import {
  researchQueryPlanService,
  type ResearchQueryPlanService,
} from "./research-query-plan.service";
import {
  buildMessageSources,
  researchQueryResultService,
  type ResearchQueryResultService,
} from "./research-query-result.service";

// Register handlers for different query and document input scenarios.
const researchConditions: ResearchConditionHandler[] = [
  handleQueryOnly,
  handleSmallDocument,
  handleSmallPastedText,
  handleLargeDocument,
  handleLargePastedText,
  handleDocumentAndPastedText,
];

export interface ExecuteResearchWorkerOptions {
  userId: string;
  query: string | undefined;
  pastedText: string | undefined;
  pastedTextSizeBytes: number;
  document: ResearchDocumentFile | undefined;
  conversationHistory: ChatMessage[];
  planApprovalStatus: PlanApprovalStatus;
  userPlanEdits: string | undefined;
  executionResearchPlan: ResearchPlanStep[];
  session: ResearchSession;
  execution: ResearchExecution;
  executeInWorker: boolean;
}

export type ResearchQueryWorkerExecutionRepo = Pick<
  IResearchExecutionRepository,
  | "setExecutionStatus"
  | "skipPendingEvents"
  | "findByExecutionId"
  | "skipPendingEvent"
>;

export type ResearchQueryWorkerDocumentLoaderPort = Pick<
  DocumentLoaderPort,
  "extractRawText"
> & {
  largeContentThresholdBytes?: number;
};

export interface ResearchQueryWorkerServiceDeps {
  executions: ResearchQueryWorkerExecutionRepo;
  conditions: ResearchConditionHandler[];
  researchGraph: ResearchWorkflowRunnerPort;
  documentLoader: ResearchQueryWorkerDocumentLoaderPort;
  createDocumentId: (executionId?: string) => string;
  formatService: Pick<ResearchQueryFormatService, "formatResponse">;
  planService: Pick<ResearchQueryPlanService, "persistPlanVersion">;
  resultService: Pick<ResearchQueryResultService, "persistAssistantResponse">;
  mapMessageSources: typeof buildMessageSources;
}

const defaultCreateDocumentId = (executionId?: string): string =>
  executionId ? buildDeterministicPointId(`doc:${executionId}`) : randomUUID();

export class ResearchQueryWorkerService {
  private readonly executions: ResearchQueryWorkerExecutionRepo;
  private readonly conditions: ResearchConditionHandler[];
  private readonly researchGraph: ResearchWorkflowRunnerPort;
  private readonly documentLoader: ResearchQueryWorkerDocumentLoaderPort;
  private readonly largeContentThresholdBytes: number;
  private readonly createDocumentId: (executionId?: string) => string;
  private readonly formatService: Pick<
    ResearchQueryFormatService,
    "formatResponse"
  >;
  private readonly planService: Pick<
    ResearchQueryPlanService,
    "persistPlanVersion"
  >;
  private readonly resultService: Pick<
    ResearchQueryResultService,
    "persistAssistantResponse"
  >;
  private readonly mapMessageSources: typeof buildMessageSources;

  constructor(deps: Partial<ResearchQueryWorkerServiceDeps> = {}) {
    this.executions = deps.executions ?? researchExecutionRepo;
    this.conditions = deps.conditions ?? researchConditions;
    this.researchGraph = deps.researchGraph ?? researchGraphWorkflow;
    this.documentLoader = deps.documentLoader ?? documentLoader;
    this.largeContentThresholdBytes =
      deps.documentLoader?.largeContentThresholdBytes ??
      LARGE_DOCUMENT_THRESHOLD_BYTES;
    this.createDocumentId = deps.createDocumentId ?? defaultCreateDocumentId;
    this.formatService = deps.formatService ?? researchQueryFormatService;
    this.planService = deps.planService ?? researchQueryPlanService;
    this.resultService = deps.resultService ?? researchQueryResultService;
    this.mapMessageSources = deps.mapMessageSources ?? buildMessageSources;
  }

  public async execute(
    options: ExecuteResearchWorkerOptions,
  ): Promise<unknown> {
    const {
      userId,
      query,
      pastedText,
      pastedTextSizeBytes,
      document,
      conversationHistory,
      planApprovalStatus,
      userPlanEdits,
      executionResearchPlan,
      session,
      execution,
      executeInWorker,
    } = options;

    const executionId = execution.executionId;

    // Mark the execution as processing before starting the research workflow.
    await this.executions.setExecutionStatus(
      executionId,
      "processing",
      null,
    );

    // Build the shared context consumed by all research condition handlers.
    const context: ResearchConditionContext = {
      query,
      pastedText,
      pastedTextSizeBytes,
      document,
      documentStoragePath: execution.input.document?.objectName,
      conversationHistory,
      planApprovalStatus,
      userPlanEdits,
      researchPlan: executionResearchPlan,
      executionId,
      largeContentThresholdBytes: this.largeContentThresholdBytes,
      runResearchGraph: (initialState) => this.researchGraph.run(initialState),
      extractDocumentText: (file) => this.documentLoader.extractRawText(file),
      createDocumentId: this.createDocumentId,

      // Centralize response formatting and persistence for every condition.
      formatResponse: async (
        mode,
        responseQuery,
        graphResult,
        approvalStatus,
        extra,
      ) => {
        let planVersionId: string | undefined;

        if (approvalStatus === "approved") {
          // Validate that the approved research workflow produced an answer.
          const answer = graphResult.finalAnswer?.trim();

          if (!answer) {
            throw new AppError(
              "Research workflow completed without producing an answer.",
              500,
            );
          }

          // Skip remaining pending events before persisting the final result.
          await this.executions.skipPendingEvents(executionId);

          // Save the assistant response with its verified sources and complete the execution.
          const sources = this.mapMessageSources(graphResult);
          await this.resultService.persistAssistantResponse(
            session,
            userId,
            answer,
            executionId,
            sources,
          );

          // Retrieve the currently active approved plan version.
          planVersionId = session.getActivePlanVersionId() ?? undefined;
        } else {
          // Reuse the existing plan version if it is already linked to execution.
          const currentExecution =
            await this.executions.findByExecutionId(executionId);

          if (currentExecution?.planVersionId) {
            planVersionId = currentExecution.planVersionId.toString();
          } else {
            // Persist a new plan version when no existing version is linked.
            const objective =
              query || pastedText || session.getInitialQuery();

            planVersionId =
              await this.planService.persistPlanVersion(
                session,
                objective,
                graphResult.researchPlan || [],
                executionId,
                userPlanEdits,
              );
          }

          // Skip irrelevant pending events based on the current approval action.
          await this.executions.skipPendingEvent(
            executionId,
            approvalStatus === "edit_requested"
              ? "plannerNode"
              : "replanNode",
          );
        }

        // Return the formatted response with session and execution identifiers.
        return {
          ...this.formatService.formatResponse(
            mode,
            responseQuery,
            graphResult,
            approvalStatus,
            extra,
          ),
          sessionId: session.getId().toString(),
          planVersionId,
          executionId,
          requestId: execution.requestId,
        };
      },
    };

    try {
      // Execute condition handlers until one handles the request.
      for (const condition of this.conditions) {
        const response = await condition(context);

        if (response !== null) {
          // Keep the execution pending when the plan still needs approval.
          if (planApprovalStatus !== "approved") {
            await this.executions.setExecutionStatus(executionId, "pending");
          }

          return response;
        }
      }
    } catch (error: unknown) {
      // Mark failed HTTP executions while allowing worker failures to be handled
      // by the background job retry mechanism.
      if (
        !executeInWorker &&
        !(error instanceof AppError && error.statusCode === 409)
      ) {
        await this.executions.setExecutionStatus(
          executionId,
          "failed",
          {
            message: error instanceof Error ? error.message : String(error),
            name: error instanceof Error ? error.name : undefined,
            occurredAt: new Date(),
          },
        );
      }

      throw error;
    }

    // Return a fallback response if no condition handler processes the request.
    return {
      message: "Request processed.",
      planApprovalStatus,
      sessionId: session.getId().toString(),
      executionId,
      requestId: execution.requestId,
    };
  }
}

export const researchQueryWorkerService =
  new ResearchQueryWorkerService();
