import { Eye, EyeOff, MapPin } from 'lucide-react';
import Avatar from '../../../components/Avatar.jsx';

export default function ProfileHeader({ profile }) {
  const { discoverable } = profile.visibility;
  const Icon = discoverable ? Eye : EyeOff;
  return (
    <header className="flex flex-wrap items-start gap-4">
      <Avatar name={profile.fullName} />
      <div className="min-w-0 flex-1">
        <h1 className="text-2xl font-semibold tracking-tight break-words">{profile.fullName}</h1>
        <p className={`mt-0.5 text-sm ${profile.headline ? '' : 'text-muted'}`}>
          {profile.headline ?? 'Add a headline so people know what you work on.'}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
          {profile.location && (
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="size-3.5" aria-hidden="true" />
              {profile.location}
            </span>
          )}
          <a href="#visibility" className="inline-flex items-center gap-1.5 hover:text-fg">
            <Icon className="size-3.5" aria-hidden="true" />
            {discoverable ? 'Discoverable by employers: on' : 'Discoverable by employers: off'}
          </a>
        </div>
      </div>
    </header>
  );
}
