import Detail from '../../../components/Detail.jsx';
import DifficultyBadge from '../../../components/DifficultyBadge.jsx';
import { LANGUAGE_LABELS, STACK_LIMIT_MB } from '../constants.js';

/** Title, difficulty, topics and limits of one version of a challenge. */
export default function ChallengeHeader({ challenge }) {
  return (
    <header className="space-y-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight break-words">{challenge.title}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          <DifficultyBadge difficulty={challenge.difficulty} />
          <span className="text-xs text-muted">
            {challenge.skills.map((s) => s.name).join(' · ')}
          </span>
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Detail label="Version">{challenge.version}</Detail>
        <Detail label="Time limit">{challenge.limits.timeLimitMs} ms per test</Detail>
        <Detail label="Memory limit">
          {challenge.limits.memoryLimitMb} MB
          <span className="block text-xs text-muted">
            Stack up to {Math.min(challenge.limits.memoryLimitMb, STACK_LIMIT_MB)} MB
          </span>
        </Detail>
        <Detail label="Languages">
          {challenge.languages.map((l) => LANGUAGE_LABELS[l] ?? l).join(', ')}
        </Detail>
      </dl>
    </header>
  );
}
