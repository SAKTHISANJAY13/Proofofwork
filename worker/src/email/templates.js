import { ORG_ROLES } from '@proofwork/shared/constants';
import { EMAIL_TEMPLATES } from '@proofwork/shared/queues';

/**
 * Plain-text email templates. Links put the token in the URL fragment (#token=...):
 * browsers never send the fragment to a server, so tokens can't land in access logs
 * or Referer headers.
 */
export function renderEmail(template, { fullName, appBaseUrl, token, organizationName, role }) {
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
    case EMAIL_TEMPLATES.ORG_APPROVED:
      return {
        subject: 'Your organization has been approved',
        text: `${hi}\n\n${organizationName} has been approved on ProofWork. You can now invite your team:\n\n${appBaseUrl}/employer`,
      };
    case EMAIL_TEMPLATES.ORG_REJECTED:
      // The reviewer's reason is shown in the app, not copied into email.
      return {
        subject: 'Your organization needs changes',
        text: `${hi}\n\nWe couldn't approve ${organizationName} on ProofWork yet. Sign in to see the reason, update the details and send them again:\n\n${appBaseUrl}/employer`,
      };
    case EMAIL_TEMPLATES.ORG_INVITE:
      // No greeting by name: the recipient may not have an account.
      return {
        subject: `You're invited to join ${organizationName} on ProofWork`,
        text: `Hello,\n\nYou've been invited to join ${organizationName} on ProofWork as ${role === ORG_ROLES.OWNER ? 'an owner' : 'a recruiter'}.\n\nAccept the invitation:\n\n${appBaseUrl}/invite#token=${token}\n\nYou'll need an employer account that uses this email address. This link expires in 7 days and works once. If you weren't expecting it, you can ignore this email.`,
      };
    default:
      throw new Error(`Unknown email template: ${template}`);
  }
}
