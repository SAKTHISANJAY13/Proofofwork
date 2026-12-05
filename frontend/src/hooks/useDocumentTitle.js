import { useEffect } from 'react';

/** Name the browser tab "<title> | ProofWork". */
export function useDocumentTitle(title) {
  useEffect(() => {
    document.title = title ? `${title} | ProofWork` : 'ProofWork';
  }, [title]);
}
