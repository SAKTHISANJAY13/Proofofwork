import { lazy } from 'react';

// Downloaded when first opened: the profile editor is large and only students use it.
export const StudentProfilePage = lazy(
  () => import('../features/students/pages/StudentProfilePage.jsx'),
);
