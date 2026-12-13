import {
  researchExecutionRepo,
  researchMessageRepo,
  researchPlanVersionRepo,
  researchSessionRepo,
  runInTransaction,
} from "../../database";

import type {
  TransactionRunner,
  TransactionSession,
} from "../../entities/common/persistence";
import type { IResearchExecutionRepository } from "../../entities/research-execution/researchExecutionRepo";
import type { IResearchMessageRepository } from "../../entities/research-message/researchMessageRepo";
import type { IResearchPlanVersionRepository } from "../../entities/research-plan/researchPlanRepo";
import type { IResearchSessionRepository } from "../../entities/research-session/researchSessionRepo";
import type { ResearchPlanVersion } from "../../entities/research-plan/researchPlanVersion";
import type { ResearchSession } from "../../entities/research-session/researchSession";
import type { ResearchPlanStep } from "./research-state";
import { UserId } from "../../entities/user/userId";
import { AppError } from "../../Error/appError";

export type ResearchQueryPlanRepo = Pick<
  IResearchPlanVersionRepository,
  "findById" | "createPlanVersion" | "updatePlanVersion"
>;

export type ResearchQueryExecutionRepo = Pick<
  IResearchExecutionRepository,
  "setPlanVersion" | "setExecutionStatus"
>;

export type ResearchQueryPlanMessageRepo = Pick<
  IResearchMessageRepository,
  "createMessage" | "getNextSequence"
>;

export class ResearchQueryPlanService {
  private readonly sessions: Pick<IResearchSessionRepository, "updateSession">;
  private readonly plans: ResearchQueryPlanRepo;
  private readonly executions: ResearchQueryExecutionRepo;
  private readonly messages: ResearchQueryPlanMessageRepo;
  private readonly runTransaction: TransactionRunner;

  constructor(
    deps: {
      sessions?: Pick<IResearchSessionRepository, "updateSession">;
      plans?: ResearchQueryPlanRepo;
      executions?: ResearchQueryExecutionRepo;
      messages?: ResearchQueryPlanMessageRepo;
      runTransaction?: TransactionRunner;
    } = {},
  ) {
    this.sessions = deps.sessions ?? researchSessionRepo;
    this.plans = deps.plans ?? researchPlanVersionRepo;
    this.executions = deps.executions ?? researchExecutionRepo;
    this.messages = deps.messages ?? researchMessageRepo;
    this.runTransaction = deps.runTransaction ?? runInTransaction;
  }

  public async persistPlanVersion(
    session: ResearchSession,
    objective: string,
    steps: ResearchPlanStep[],
    executionId: string,
    changeSummary?: string,
  ): Promise<string> {
    // Reject empty plans before starting the database transaction.
    if (steps.length === 0) {
      throw new AppError("Research workflow returned an empty plan.", 500);
    }

    const sessionId = session.getId().toString();

    // Keep all plan, execution, message, and session updates atomic.
    return await this.runTransaction(async (dbSession) => {
      const previousPendingPlanId = session.getPendingPlanVersionId();
      let previousPendingPlan: ResearchPlanVersion | null = null;

      // Fetch and validate the previously pending plan, if one exists.
      if (previousPendingPlanId) {
        previousPendingPlan = await this.plans.findById(
          previousPendingPlanId,
          dbSession,
        );

        if (
          !previousPendingPlan ||
          previousPendingPlan.getSessionId().toString() !== sessionId
        ) {
          throw new AppError("Pending research plan was not found.", 409);
        }
      }

      // Create the next version based on the session's current plan version.
      const version = session.getCurrentPlanVersion() + 1;
      const planVersion = await this.plans.createPlanVersion(
          {
            sessionId,
            version,
            basedOnVersion: session.getCurrentPlanVersion() || null,
            createdBy: "ai",
            status: "pending_approval",
            plan: {
              title: objective.slice(0, 80) || "Research plan",
              objective,
              steps: steps.map((step) => ({
                stepId: step.id,
                title: step.title,
                description: step.description ?? "",
                dependsOn: step.dependsOn ?? [],
              })),
            },
            changeSummary: changeSummary || null,
          },
          dbSession,
        );

      // Mark the older pending plan as superseded when a new version replaces it.
      if (
        previousPendingPlan &&
        previousPendingPlan.getStatus() !== "approved" &&
        previousPendingPlan.getStatus() !== "superseded"
      ) {
        previousPendingPlan.supersede();
        await this.plans.updatePlanVersion(previousPendingPlan, dbSession);
      }

      // Update the session with the newly created pending plan.
      session.setPendingPlan(planVersion.getId().toString(), version);
      const planVersionId = planVersion.getId().toString();

      // Link the execution to the new plan and mark it as awaiting approval.
      await this.executions.setPlanVersion(
        executionId,
        planVersionId,
        dbSession,
      );
      await this.executions.setExecutionStatus(
        executionId,
        "pending",
        null,
        dbSession,
      );

      // Save an assistant message informing the user that the plan is ready.
      await this.messages.createMessage(
        {
          sessionId,
          userId: session.getUserId().toString(),
          sequence: await this.messages.getNextSequence(
            sessionId,
            dbSession,
          ),
          role: "assistant",
          content: "I have prepared a research plan for your review.",
          executionId,
          planVersionId,
        },
        dbSession,
      );

      // Update the message count and persist the session changes.
      session.incrementMessageCount();
      await this.sessions.updateSession(session, dbSession);

      return planVersionId;
    });
  }

  public async approvePendingPlan(
    session: ResearchSession,
    userId: string,
    outerDbSession?: TransactionSession,
  ): Promise<void> {
    const pendingPlanId = session.getPendingPlanVersionId();

    // Handle repeated approval requests when the active plan is already approved.
    if (!pendingPlanId) {
      const activePlanVersionId = session.getActivePlanVersionId();

      if (activePlanVersionId) {
        const activePlan = await this.plans.findById(
          activePlanVersionId,
          outerDbSession,
        );

        if (activePlan?.getStatus() === "approved") return;
      }

      throw new AppError(
        "No pending research plan is available to approve.",
        409,
      );
    }

    const approveWork = async (dbSession: TransactionSession) => {
      const pendingPlan = await this.plans.findById(pendingPlanId, dbSession);

      // Ensure the plan exists and belongs to the requested session.
      if (
        !pendingPlan ||
        pendingPlan.getSessionId().toString() !== session.getId().toString()
      ) {
        throw new AppError("Pending research plan was not found.", 409);
      }

      // Prevent approval if the plan is no longer awaiting approval.
      if (pendingPlan.getStatus() !== "pending_approval") {
        throw new AppError("Research plan is no longer awaiting approval.", 409);
      }

      // Record the approving user and change the plan status.
      pendingPlan.approve(new UserId(userId));
      await this.plans.updatePlanVersion(pendingPlan, dbSession);

      // Set the approved plan as active in the research session.
      session.approvePlan(pendingPlanId);
      await this.sessions.updateSession(session, dbSession);
    };

    // Approve the plan and update the session within one transaction.
    if (outerDbSession) {
      await approveWork(outerDbSession);
    } else {
      await this.runTransaction(approveWork);
    }
  }
}

export const researchQueryPlanService = new ResearchQueryPlanService();
