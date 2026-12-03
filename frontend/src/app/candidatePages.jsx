import { lazy } from 'react';

// Downloaded when first opened: only employers need them.
export const CandidateSearchPage = lazy(
  () => import('../features/candidates/pages/CandidateSearchPage.jsx'),
);
export const CandidatePage = lazy(() => import('../features/candidates/pages/CandidatePage.jsx'));
