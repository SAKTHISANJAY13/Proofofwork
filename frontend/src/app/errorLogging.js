/**
 * What a production build writes to the console when a page fails to render: the kind
 * of error only. An error object can carry whatever the page was working with, and
 * React and React Router would each print all of it.
 */
export function logErrorName(error) {
  console.error('The page could not be shown:', error?.name ?? 'Error'); // eslint-disable-line no-console
}

/** Options for createRoot and RouterProvider. Development keeps the full default logs. */
export const errorLogging = (production) =>
  production
    ? {
        root: { onCaughtError: logErrorName, onUncaughtError: logErrorName },
        router: { onError: logErrorName },
      }
    : { root: {}, router: {} };
