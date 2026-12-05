import { Suspense } from 'react';
import { Outlet } from 'react-router';
import Spinner from '../../components/Spinner.jsx';

/**
 * Around every administration page. The administration navigation is in the
 * application sidebar (layouts/navigation.js).
 */
export default function AdminLayout() {
  return (
    // Keeps the page frame in place while a page downloads.
    <Suspense fallback={<Spinner label="Loading the page…" />}>
      <Outlet />
    </Suspense>
  );
}
