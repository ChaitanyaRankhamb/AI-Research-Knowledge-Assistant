/**
 * Provider-agnostic payload for dispatching an account verification notification.
 */
export interface VerificationNotificationPayload {
  recipientId: string;
  email: string;
  username?: string;
  verificationCode: number;
  expirationMinutes: number;
  appName: string;
}

/**
 * Port interface decoupling transactional notifications (Novu, Resend, SMTP, SES)
 * from user and verification application services.
 */
export interface NotificationPort {
  readonly providerName: string;
  sendVerificationCode(payload: VerificationNotificationPayload): Promise<void>;
}
