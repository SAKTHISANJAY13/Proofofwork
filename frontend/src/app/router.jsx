import { createBrowserRouter } from 'react-router';
import AppLayout from '../layouts/AppLayout.jsx';
import {
  ChallengeOverviewPage,
  ChallengesPage,
  EditDraftPage,
  NewChallengePage,
  TestCasePage,
  VersionPage,
  ChallengeListPage,
  ChallengePage,
} from './challengePages.jsx';
import {
  PinnedChallengePage,
  SubmissionDetailPage,
  SubmissionListPage,
  SkillEvidencePage,
} from './submissionPages.jsx';
import {
  CandidatePage,
  CandidateSearchPage,
  ComparePage,
  ShortlistPage,
} from './candidatePages.jsx';
import { AuditPage, OperationsPage, SkillsPage, UserPage, UsersPage } from './adminPages.jsx';
import AdminLayout from '../features/admin/AdminLayout.jsx';
import HomePage from '../features/home/HomePage.jsx';
import AdminHomePage from '../features/admin/pages/AdminHomePage.jsx';
import EvidenceAdminPage from '../features/admin/pages/EvidenceAdminPage.jsx';
import ReviewDetailPage from '../features/admin/pages/ReviewDetailPage.jsx';
import ReviewListPage from '../features/admin/pages/ReviewListPage.jsx';
import InvitePage from '../features/invites/pages/InvitePage.jsx';
import OrganizationLayout from '../features/organizations/OrganizationLayout.jsx';
import MembersPage from '../features/organizations/pages/MembersPage.jsx';
import OrganizationDetailsPage from '../features/organizations/pages/OrganizationDetailsPage.jsx';
import OrganizationOverviewPage from '../features/organizations/pages/OrganizationOverviewPage.jsx';
import PublicProfilePage from '../features/publicProfile/pages/PublicProfilePage.jsx';
import StudentHomePage from '../features/students/pages/StudentHomePage.jsx';
import StudentProfilePage from '../features/students/pages/StudentProfilePage.jsx';
import NotFoundPage from '../features/system/NotFoundPage.jsx';
import RouteErrorPage from '../features/system/RouteErrorPage.jsx';
import { AuthProvider } from '../features/auth/AuthProvider.jsx';
import { GuestOnly, RequireAuth, RequireRole } from '../features/auth/guards.jsx';
import LoginPage from '../features/auth/pages/LoginPage.jsx';
import RegisterPage from '../features/auth/pages/RegisterPage.jsx';
import CheckEmailPage from '../features/auth/pages/CheckEmailPage.jsx';
import VerifyEmailPage from '../features/auth/pages/VerifyEmailPage.jsx';
import ForgotPasswordPage from '../features/auth/pages/ForgotPasswordPage.jsx';
import ResetPasswordPage from '../features/auth/pages/ResetPasswordPage.jsx';
import SecuritySettingsPage from '../features/account/pages/SecuritySettingsPage.jsx';

/**
 * Route table. Exported separately from the router instance so tests can mount
 * the same routes in a memory router.
 */
export const routes = [
  {
    path: '/',
    element: (
      <AuthProvider>
        <AppLayout />
      </AuthProvider>
    ),
    errorElement: <RouteErrorPage />,
    children: [
      { index: true, element: <HomePage /> },

      // Signed-out only
      {
        element: <GuestOnly />,
        children: [
          { path: 'login', element: <LoginPage /> },
          { path: 'register', element: <RegisterPage /> },
        ],
      },

      // Anyone (these work signed in or out)
      { path: 'check-email', element: <CheckEmailPage /> },
      { path: 'verify-email', element: <VerifyEmailPage /> },
      { path: 'forgot-password', element: <ForgotPasswordPage /> },
      { path: 'reset-password', element: <ResetPasswordPage /> },
      // Public profile: the secret is in the URL fragment (/p#<token>).
      { path: 'p', element: <PublicProfilePage /> },
      // Invitation: the secret is in the URL fragment (/invite#token=…).
      { path: 'invite', element: <InvitePage /> },

      // Signed-in only
      {
        element: <RequireAuth />,
        children: [
          { path: 'settings/security', element: <SecuritySettingsPage /> },
          // Published challenges: any signed-in account.
          { path: 'challenges', element: <ChallengeListPage /> },
          { path: 'challenges/:slug', element: <ChallengePage /> },
          {
            element: <RequireRole roles={['STUDENT']} />,
            children: [
              { path: 'student', element: <StudentHomePage /> },
              { path: 'student/profile', element: <StudentProfilePage /> },
              { path: 'student/skills/:slug', element: <SkillEvidencePage /> },
              { path: 'submissions', element: <SubmissionListPage /> },
              { path: 'submissions/:id', element: <SubmissionDetailPage /> },
              { path: 'submissions/:id/challenge', element: <PinnedChallengePage /> },
            ],
          },
          {
            element: <RequireRole roles={['EMPLOYER']} />,
            children: [
              {
                path: 'employer',
                element: <OrganizationLayout />,
                children: [
                  { index: true, element: <OrganizationOverviewPage /> },
                  { path: 'organization', element: <OrganizationDetailsPage /> },
                  { path: 'organization/members', element: <MembersPage /> },
                  { path: 'candidates', element: <CandidateSearchPage /> },
                  { path: 'candidates/:studentId', element: <CandidatePage /> },
                  { path: 'shortlist', element: <ShortlistPage /> },
                  { path: 'shortlist/compare', element: <ComparePage /> },
                ],
              },
            ],
          },
          {
            element: <RequireRole roles={['ADMIN']} />,
            children: [
              {
                element: <AdminLayout />,
                children: [
                  { path: 'admin', element: <AdminHomePage /> },
                  { path: 'admin/evidence', element: <EvidenceAdminPage /> },
                  { path: 'admin/organizations', element: <ReviewListPage /> },
                  { path: 'admin/organizations/:id', element: <ReviewDetailPage /> },
                  { path: 'admin/challenges', element: <ChallengesPage /> },
                  { path: 'admin/challenges/new', element: <NewChallengePage /> },
                  { path: 'admin/challenges/:id', element: <ChallengeOverviewPage /> },
                  { path: 'admin/challenges/:id/edit', element: <EditDraftPage /> },
                  { path: 'admin/challenges/:id/tests/new', element: <TestCasePage /> },
                  { path: 'admin/challenges/:id/tests/:testId', element: <TestCasePage /> },
                  { path: 'admin/challenges/:id/versions/:number', element: <VersionPage /> },
                  { path: 'admin/users', element: <UsersPage /> },
                  { path: 'admin/users/:id', element: <UserPage /> },
                  { path: 'admin/skills', element: <SkillsPage /> },
                  { path: 'admin/operations', element: <OperationsPage /> },
                  { path: 'admin/audit', element: <AuditPage /> },
                ],
              },
            ],
          },
        ],
      },

      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
