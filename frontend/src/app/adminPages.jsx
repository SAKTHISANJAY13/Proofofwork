import { lazy } from 'react';

// Downloaded when first opened: only administrators need them.
export const UsersPage = lazy(() => import('../features/admin/pages/UsersPage.jsx'));
export const UserPage = lazy(() => import('../features/admin/pages/UserPage.jsx'));
export const SkillsPage = lazy(() => import('../features/admin/pages/SkillsPage.jsx'));
export const OperationsPage = lazy(() => import('../features/admin/pages/OperationsPage.jsx'));
export const AuditPage = lazy(() => import('../features/admin/pages/AuditPage.jsx'));
export const AdminHomePage = lazy(() => import('../features/admin/pages/AdminHomePage.jsx'));
export const EvidenceAdminPage = lazy(
  () => import('../features/admin/pages/EvidenceAdminPage.jsx'),
);
export const ReviewDetailPage = lazy(() => import('../features/admin/pages/ReviewDetailPage.jsx'));
export const ReviewListPage = lazy(() => import('../features/admin/pages/ReviewListPage.jsx'));
