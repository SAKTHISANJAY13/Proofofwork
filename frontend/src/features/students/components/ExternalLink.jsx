import { ExternalLink as Icon } from 'lucide-react';

/** A student-supplied link: https only, opened without referrer or opener access. */
export default function ExternalLink({ href }) {
  if (!href || !href.startsWith('https://')) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="inline-flex max-w-full items-center gap-1.5 text-accent hover:underline"
    >
      <span className="truncate">{href.replace(/^https:\/\/(www\.)?/, '').replace(/\/$/, '')}</span>
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}
