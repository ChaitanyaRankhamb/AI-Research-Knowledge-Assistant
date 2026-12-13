import type { Novu } from "@novu/api";
import { getNovuClient } from "../../config/novu.config";
import { AppError } from "../../Error/appError";
import type {
  NotificationPort,
  VerificationNotificationPayload,
} from "./notification.port";

// Defines the minimum Novu client functionality required by this adapter.
export interface NovuTriggerClient {
  trigger: Novu["trigger"];
}

/**
 * Novu SDK adapter implementing NotificationPort.
 * Encapsulates NOVU_WORKFLOW_ID lookup, subscriber shaping, and Novu error translation.
 */
export class NovuNotificationAdapter implements NotificationPort {
  public readonly providerName = "Novu";

  // Providers resolve the Novu client and workflow ID when needed.
  private readonly clientProvider: () => NovuTriggerClient | null;
  private readonly workflowIdProvider: () => string | undefined;

  constructor(
    deps: {
      client?: NovuTriggerClient | null;
      workflowId?: string;
    } = {},
  ) {
    // Uses an injected client for testing or the configured Novu client by default.
    this.clientProvider =
      deps.client !== undefined ? () => deps.client ?? null : getNovuClient;

    // Uses an injected workflow ID or reads it from environment variables.
    this.workflowIdProvider =
      deps.workflowId !== undefined
        ? () => deps.workflowId
        : () => process.env.NOVU_WORKFLOW_ID?.trim();
  }

  // Sends a verification code through the configured Novu workflow.
  public async sendVerificationCode(
    payload: VerificationNotificationPayload,
  ): Promise<void> {
    // Retrieve the workflow responsible for sending verification notifications.
    const workflowId = this.workflowIdProvider();

    if (!workflowId) {
      throw new AppError(
        `${this.providerName} verification workflow is not configured.`,
        500,
      );
    }

    // Resolve the Novu client before triggering the notification.
    const client = this.clientProvider();

    if (!client) {
      throw new AppError(
        `${this.providerName} notification service is not configured.`,
        503,
      );
    }

    // Use a fallback name when the recipient's username is unavailable.
    const displayName = payload.username || "User";

    try {
      // Trigger the Novu workflow with recipient details and notification data.
      await client.trigger({
        workflowId,
        to: {
          subscriberId: payload.recipientId,
          email: payload.email,
          firstName: displayName,
        },
        payload: {
          username: displayName,
          verificationCode: payload.verificationCode,
          appName: payload.appName,
          expirationMinutes: payload.expirationMinutes,
        },
      });
    } catch (error) {
      // Log the provider error and expose a consistent application-level error.
      console.error(
        `[${this.providerName}] Failed to trigger verification workflow:`,
        error,
      );

      throw new AppError(
        "Failed to send verification email. Please try again.",
        502,
      );
    }
  }
}