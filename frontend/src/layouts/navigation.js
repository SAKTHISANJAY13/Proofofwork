import {
  Activity,
  BadgeCheck,
  Building2,
  Code,
  History,
  House,
  LayoutDashboard,
  ScrollText,
  Search,
  ShieldCheck,
  Sparkles,
  Tags,
  UserRound,
  Users,
} from 'lucide-react';
import { homePathFor } from '../features/auth/routing.js';

const SECURITY = { to: '/settings/security', label: 'Security', icon: ShieldCheck };

/**
 * The sidebar of each role: named groups of links. Showing a link is convenience only;
 * routes are guarded and the server authorizes every request. A group's label is also
 * the accessible name of its navigation landmark. "Account" comes last: the shell puts
 * the signed-in name and Sign out in it.
 */
export function navigationFor(user) {
  const home = { to: homePathFor(user), label: 'Home', icon: House, end: true };
  if (user.role === 'ADMIN') {
    return [
      {
        label: 'Administration',
        links: [
          { to: '/admin', label: 'Overview', icon: LayoutDashboard, end: true },
          { to: '/admin/users', label: 'Users', icon: Users },
          { to: '/admin/organizations', label: 'Organizations', icon: Building2 },
          { to: '/admin/challenges', label: 'Challenges', icon: Code },
          { to: '/admin/skills', label: 'Skills', icon: Tags },
          { to: '/admin/evidence', label: 'Evidence', icon: BadgeCheck },
          { to: '/admin/operations', label: 'Operations', icon: Activity },
          { to: '/admin/audit', label: 'Audit', icon: ScrollText },
        ],
      },
      // No Home here: for an administrator it is the Overview above.
      { label: 'Account', links: [SECURITY] },
    ];
  }
  const links =
    user.role === 'EMPLOYER'
      ? [
          { to: '/employer/candidates', label: 'Candidates', icon: Search },
          { to: '/employer/organization', label: 'Organization', icon: Building2 },
        ]
      : [
          { to: '/challenges', label: 'Challenges', icon: Code },
          { to: '/submissions', label: 'Submissions', icon: History },
          { to: '/student/insights', label: 'Skill guidance', icon: Sparkles },
          { to: '/student/profile', label: 'Profile', icon: UserRound },
        ];
  return [{ label: 'Account', links: [home, ...links, SECURITY] }];
}
