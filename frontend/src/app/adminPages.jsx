import { lazy } from 'react';

// Downloaded when first opened: only administrators need them.
export const UsersPage = lazy(() => import('../features/admin/pages/UsersPage.jsx'));
export const UserPage = lazy(() => import('../features/admin/pages/UserPage.jsx'));
export const SkillsPage = lazy(() => import('../features/admin/pages/SkillsPage.jsx'));
export const OperationsPage = lazy(() => import('../features/admin/pages/OperationsPage.jsx'));
export const AuditPage = lazy(() => import('../features/admin/pages/AuditPage.jsx'));
