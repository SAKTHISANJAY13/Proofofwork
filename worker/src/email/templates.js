import { EMAIL_TEMPLATES } from '@proofwork/shared/queues';

/**
 * Plain-text email templates. Links put the token in the URL fragment (#token=...):
 * browsers never send the fragment to a server, so tokens can't land in access logs
 * or Referer headers.
 */
export function renderEmail(template, { fullName, appBaseUrl, token }) {
  const hi = `Hi ${fullName},`;
  switch (template) {
    case EMAIL_TEMPLATES.VERIFY_EMAIL:
      return {
        subject: 'Verify your ProofWork email',
        text: `${hi}\n\nConfirm your email address to finish setting up your account:\n\n${appBaseUrl}/verify-email#token=${token}\n\nThis link expires in 24 hours. If you didn't create a ProofWork account, you can ignore this email.`,
      };
    case EMAIL_TEMPLATES.ACCOUNT_EXISTS:
      return {
        subject: 'Your ProofWork account',
        text: `${hi}\n\nSomeone tried to create a ProofWork account with this email address. You already have an account.\n\nIf it was you, sign in at ${appBaseUrl}/login, or reset your password at ${appBaseUrl}/forgot-password.\n\nIf it wasn't you, no action is needed.`,
      };
    case EMAIL_TEMPLATES.RESET_PASSWORD:
      return {
        subject: 'Reset your ProofWork password',
        text: `${hi}\n\nUse this link to choose a new password:\n\n${appBaseUrl}/reset-password#token=${token}\n\nThis link expires in 30 minutes. If you didn't ask for a reset, you can ignore this email; your password won't change.`,
      };
    case EMAIL_TEMPLATES.PASSWORD_CHANGED:
      return {
        subject: 'Your ProofWork password was changed',
        text: `${hi}\n\nThe password for your ProofWork account was just changed, and all other devices were signed out.\n\nIf this wasn't you, reset your password immediately at ${appBaseUrl}/forgot-password.`,
      };
    default:
      throw new Error(`Unknown email template: ${template}`);
  }
}
