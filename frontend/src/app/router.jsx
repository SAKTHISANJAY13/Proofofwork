import { createBrowserRouter } from 'react-router';
import AppLayout from '../layouts/AppLayout.jsx';
import HomePage from '../features/home/HomePage.jsx';
import RoleHomePage from '../features/home/RoleHomePage.jsx';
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

      // Signed-in only
      {
        element: <RequireAuth />,
        children: [
          { path: 'settings/security', element: <SecuritySettingsPage /> },
          {
            element: <RequireRole roles={['STUDENT']} />,
            children: [
              { path: 'student', element: <StudentHomePage /> },
              { path: 'student/profile', element: <StudentProfilePage /> },
            ],
          },
          {
            element: <RequireRole roles={['EMPLOYER']} />,
            children: [{ path: 'employer', element: <RoleHomePage role="EMPLOYER" /> }],
          },
          {
            element: <RequireRole roles={['ADMIN']} />,
            children: [{ path: 'admin', element: <RoleHomePage role="ADMIN" /> }],
          },
        ],
      },

      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
