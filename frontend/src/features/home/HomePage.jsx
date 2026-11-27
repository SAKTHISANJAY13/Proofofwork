import ApiStatus from './ApiStatus.jsx';

/** Placeholder landing page. The real landing page is built in a later phase. */
export default function HomePage() {
  return (
    <section className="max-w-2xl space-y-6">
      <h1 className="text-4xl font-semibold tracking-tight">
        Don&rsquo;t just claim a skill. <span className="text-accent">Prove it.</span>
      </h1>
      <p className="text-lg text-muted">
        ProofWork turns practical coding challenges into evidence that can be traced back to its
        source, so skills are judged by what someone can actually do.
      </p>
      <ApiStatus />
    </section>
  );
}
