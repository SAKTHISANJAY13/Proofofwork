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
import {
  AdminHomePage,
  AuditPage,
  EvidenceAdminPage,
  OperationsPage,
  ReviewDetailPage,
  ReviewListPage,
  SkillsPage,
  UserPage,
  UsersPage,
} from './adminPages.jsx';
import { StudentProfilePage } from './studentPages.jsx';
import { InsightsPage } from './insightPages.jsx';
import AdminLayout from '../features/admin/AdminLayout.jsx';
import HomePage from '../features/home/HomePage.jsx';
import InvitePage from '../features/invites/pages/InvitePage.jsx';
import OrganizationLayout from '../features/organizations/OrganizationLayout.jsx';
import MembersPage from '../features/organizations/pages/MembersPage.jsx';
import OrganizationDetailsPage from '../features/organizations/pages/OrganizationDetailsPage.jsx';
import OrganizationOverviewPage from '../features/organizations/pages/OrganizationOverviewPage.jsx';
import PublicProfilePage from '../features/publicProfile/pages/PublicProfilePage.jsx';
import StudentHomePage from '../features/students/pages/StudentHomePage.jsx';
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
 * the same routes in a memory router. `handle.title` names the browser tab; it is fixed
 * text, so no person's name or record title is left in browser history.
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
      {
        index: true,
        handle: { title: 'Evidence-based skill verification' },
        element: <HomePage />,
      },

      // Signed-out only
      {
        element: <GuestOnly />,
        children: [
          { path: 'login', handle: { title: 'Sign In' }, element: <LoginPage /> },
          { path: 'register', handle: { title: 'Create Account' }, element: <RegisterPage /> },
        ],
      },

      // Anyone (these work signed in or out)
      { path: 'check-email', handle: { title: 'Check Your Email' }, element: <CheckEmailPage /> },
      { path: 'verify-email', handle: { title: 'Verify Email' }, element: <VerifyEmailPage /> },
      {
        path: 'forgot-password',
        handle: { title: 'Forgot Password' },
        element: <ForgotPasswordPage />,
      },
      {
        path: 'reset-password',
        handle: { title: 'Reset Password' },
        element: <ResetPasswordPage />,
      },
      // Public profile: the secret is in the URL fragment (/p#<token>).
      { path: 'p', handle: { title: 'Public Profile' }, element: <PublicProfilePage /> },
      // Invitation: the secret is in the URL fragment (/invite#token=…).
      { path: 'invite', handle: { title: 'Invitation' }, element: <InvitePage /> },

      // Signed-in only
      {
        element: <RequireAuth />,
        children: [
          {
            path: 'settings/security',
            handle: { title: 'Account Security' },
            element: <SecuritySettingsPage />,
          },
          // Published challenges: any signed-in account.
          {
            path: 'challenges',
            handle: { title: 'Browse Challenges' },
            element: <ChallengeListPage />,
          },
          { path: 'challenges/:slug', handle: { title: 'Challenge' }, element: <ChallengePage /> },
          {
            element: <RequireRole roles={['STUDENT']} />,
            children: [
              {
                path: 'student',
                handle: { title: 'Student Dashboard' },
                element: <StudentHomePage />,
              },
              {
                path: 'student/profile',
                handle: { title: 'My Profile' },
                element: <StudentProfilePage />,
              },
              {
                path: 'student/skills/:slug',
                handle: { title: 'Skill Evidence' },
                element: <SkillEvidencePage />,
              },
              {
                path: 'student/insights',
                handle: { title: 'Skill Guidance' },
                element: <InsightsPage />,
              },
              {
                path: 'submissions',
                handle: { title: 'My Submissions' },
                element: <SubmissionListPage />,
              },
              {
                path: 'submissions/:id',
                handle: { title: 'Submission' },
                element: <SubmissionDetailPage />,
              },
              {
                path: 'submissions/:id/challenge',
                handle: { title: 'Submitted Challenge Version' },
                element: <PinnedChallengePage />,
              },
            ],
          },
          {
            element: <RequireRole roles={['EMPLOYER']} />,
            children: [
              {
                path: 'employer',
                element: <OrganizationLayout />,
                children: [
                  {
                    index: true,
                    handle: { title: 'Organization Overview' },
                    element: <OrganizationOverviewPage />,
                  },
                  {
                    path: 'organization',
                    handle: { title: 'Organization Settings' },
                    element: <OrganizationDetailsPage />,
                  },
                  {
                    path: 'organization/members',
                    handle: { title: 'Organization Members' },
                    element: <MembersPage />,
                  },
                  {
                    path: 'candidates',
                    handle: { title: 'Candidate Discovery' },
                    element: <CandidateSearchPage />,
                  },
                  {
                    path: 'candidates/:studentId',
                    handle: { title: 'Candidate' },
                    element: <CandidatePage />,
                  },
                  { path: 'shortlist', handle: { title: 'Shortlist' }, element: <ShortlistPage /> },
                  {
                    path: 'shortlist/compare',
                    handle: { title: 'Compare Candidates' },
                    element: <ComparePage />,
                  },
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
                  {
                    path: 'admin',
                    handle: { title: 'Admin Dashboard' },
                    element: <AdminHomePage />,
                  },
                  {
                    path: 'admin/evidence',
                    handle: { title: 'Skill Evidence Administration' },
                    element: <EvidenceAdminPage />,
                  },
                  {
                    path: 'admin/organizations',
                    handle: { title: 'Organization Review' },
                    element: <ReviewListPage />,
                  },
                  {
                    path: 'admin/organizations/:id',
                    handle: { title: 'Review Organization' },
                    element: <ReviewDetailPage />,
                  },
                  {
                    path: 'admin/challenges',
                    handle: { title: 'Manage Challenges' },
                    element: <ChallengesPage />,
                  },
                  {
                    path: 'admin/challenges/new',
                    handle: { title: 'New Challenge' },
                    element: <NewChallengePage />,
                  },
                  {
                    path: 'admin/challenges/:id',
                    handle: { title: 'Challenge Overview' },
                    element: <ChallengeOverviewPage />,
                  },
                  {
                    path: 'admin/challenges/:id/edit',
                    handle: { title: 'Edit Draft' },
                    element: <EditDraftPage />,
                  },
                  {
                    path: 'admin/challenges/:id/tests/new',
                    handle: { title: 'Add Test Case' },
                    element: <TestCasePage />,
                  },
                  {
                    path: 'admin/challenges/:id/tests/:testId',
                    handle: { title: 'Edit Test Case' },
                    element: <TestCasePage />,
                  },
                  {
                    path: 'admin/challenges/:id/versions/:number',
                    handle: { title: 'Challenge Version' },
                    element: <VersionPage />,
                  },
                  { path: 'admin/users', handle: { title: 'Users' }, element: <UsersPage /> },
                  {
                    path: 'admin/users/:id',
                    handle: { title: 'User Account' },
                    element: <UserPage />,
                  },
                  { path: 'admin/skills', handle: { title: 'Skills' }, element: <SkillsPage /> },
                  {
                    path: 'admin/operations',
                    handle: { title: 'Operations' },
                    element: <OperationsPage />,
                  },
                  { path: 'admin/audit', handle: { title: 'Audit Log' }, element: <AuditPage /> },
                ],
              },
            ],
          },
        ],
      },

      { path: '*', handle: { title: 'Page Not Found' }, element: <NotFoundPage /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
