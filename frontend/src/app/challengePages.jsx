import { lazy } from 'react';

// The challenge pages are downloaded when first opened: they carry the Markdown
// library, which signing in and the other pages don't need. AppLayout shows a spinner
// meanwhile, and a failed download lands on the route error page.
export const ChallengeOverviewPage = lazy(
  () => import('../features/admin/challenges/pages/ChallengeOverviewPage.jsx'),
);
export const ChallengesPage = lazy(
  () => import('../features/admin/challenges/pages/ChallengesPage.jsx'),
);
export const EditDraftPage = lazy(
  () => import('../features/admin/challenges/pages/EditDraftPage.jsx'),
);
export const NewChallengePage = lazy(
  () => import('../features/admin/challenges/pages/NewChallengePage.jsx'),
);
export const TestCasePage = lazy(
  () => import('../features/admin/challenges/pages/TestCasePage.jsx'),
);
export const VersionPage = lazy(() => import('../features/admin/challenges/pages/VersionPage.jsx'));
export const ChallengeListPage = lazy(
  () => import('../features/challenges/pages/ChallengeListPage.jsx'),
);
export const ChallengePage = lazy(() => import('../features/challenges/pages/ChallengePage.jsx'));
