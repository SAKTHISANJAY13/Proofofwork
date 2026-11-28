import { useOutletContext } from 'react-router';

/** { membership, setMembership, reload, lostAccess } from OrganizationLayout. */
export function useOrganization() {
  return useOutletContext();
}
