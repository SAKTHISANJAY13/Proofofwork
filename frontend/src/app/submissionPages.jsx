import { lazy } from 'react';

// Downloaded when first opened, like the challenge pages (they share their libraries).
export const SubmissionListPage = lazy(
  () => import('../features/submissions/pages/SubmissionListPage.jsx'),
);
export const SubmissionDetailPage = lazy(
  () => import('../features/submissions/pages/SubmissionDetailPage.jsx'),
);
export const SkillEvidencePage = lazy(
  () => import('../features/evidence/pages/SkillEvidencePage.jsx'),
);
export const PinnedChallengePage = lazy(
  () => import('../features/submissions/pages/PinnedChallengePage.jsx'),
);
