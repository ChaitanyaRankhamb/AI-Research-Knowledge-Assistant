import type { User } from "../../entities/user/user";
import type {
  NotificationPort,
  VerificationNotificationPayload,
} from "./notification.port";
import { NovuNotificationAdapter } from "./novu-notification.adapter";

// Export the concrete adapter and notification contracts for other modules.
export { NovuNotificationAdapter };
export type { NotificationPort, VerificationNotificationPayload };

// Centralized verification notification configuration.
export const VERIFICATION_APP_NAME = "AI Research & Knowledge Assistant";
export const VERIFICATION_EXPIRY_MINUTES = 15;

/**
 * Converts domain User data and a verification code into a
 * provider-independent notification payload.
 */
export function buildVerificationNotificationPayload(
  user: User,
  verificationCode: number,
): VerificationNotificationPayload {
  return {
    recipientId: user.id.toString(), // Unique identifier of the notification recipient.
    email: user.getEmail(), // Recipient's email address.
    username: user.getUsername(), // Recipient's display name.
    verificationCode, // OTP sent to the user for verification.
    expirationMinutes: VERIFICATION_EXPIRY_MINUTES, // OTP validity duration.
    appName: VERIFICATION_APP_NAME, // Application name displayed in the notification.
  };
}

// Composition boundary: selects Novu as the active notification provider.
export const notificationProvider: NotificationPort =
  new NovuNotificationAdapter();