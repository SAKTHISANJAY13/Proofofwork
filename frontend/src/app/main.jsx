import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import '@fontsource-variable/inter';
import '../styles/index.css';
import { errorLogging } from './errorLogging.js';
import { router } from './router.jsx';

const logging = errorLogging(import.meta.env.PROD);

createRoot(document.getElementById('root'), logging.root).render(
  <StrictMode>
    <RouterProvider router={router} {...logging.router} />
  </StrictMode>,
);
