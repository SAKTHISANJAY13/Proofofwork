export const ROLE_LABELS = { STUDENT: 'Student', EMPLOYER: 'Employer', ADMIN: 'Administrator' };

export const USER_STATUS_LABELS = { ACTIVE: 'Active', SUSPENDED: 'Suspended' };

export const AUDIT_LABELS = {
  ACCOUNT_DELETED: 'Account deleted',
  ADMIN_CREATED: 'Administrator created',
  USER_SUSPENDED: 'Account suspended',
  USER_REACTIVATED: 'Account reactivated',
  ORG_CREATED: 'Organization created',
  ORG_RESUBMITTED: 'Organization sent for review again',
  ORG_APPROVED: 'Organization approved',
  ORG_REJECTED: 'Organization not approved',
  ORG_SUSPENDED: 'Organization suspended',
  ORG_REACTIVATED: 'Organization reactivated',
  ORG_MEMBER_JOINED: 'Member joined',
  ORG_MEMBER_ROLE_CHANGED: 'Member role changed',
  ORG_MEMBER_REMOVED: 'Member removed',
  ORG_DELETED: 'Organization deleted',
  CHALLENGE_CREATED: 'Challenge created',
  CHALLENGE_VERSION_CREATED: 'Challenge version started',
  CHALLENGE_DRAFT_DISCARDED: 'Challenge draft discarded',
  CHALLENGE_TESTS_CHANGED: 'Challenge tests changed',
  CHALLENGE_PUBLISHED: 'Challenge published',
  CHALLENGE_ARCHIVED: 'Challenge archived',
  CHALLENGE_DELETED: 'Challenge deleted',
  CHALLENGE_VALIDATION_REQUESTED: 'Challenge check requested',
  EVIDENCE_RECALCULATION_REQUESTED: 'Evidence recalculation requested',
};

export const TARGET_LABELS = {
  ORGANIZATION: 'Organization',
  CHALLENGE: 'Challenge',
  STUDENT: 'Student',
  USER: 'Account',
};

export const DETAIL_LABELS = {
  reason: 'Reason',
  reasonRedacted: 'Reason removed',
  revision: 'Revision',
  from: 'From',
  to: 'To',
  role: 'Role',
  left: 'Left on their own',
  version: 'Version',
  change: 'Change',
  visibility: 'Visibility',
  scope: 'Scope',
  marked: 'Students marked',
  rulesVersion: 'Rules version',
};

export const options = (labels, all) => [
  { value: '', label: all },
  ...Object.entries(labels).map(([value, label]) => ({ value, label })),
];
