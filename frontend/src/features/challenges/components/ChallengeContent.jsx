import CodeBlock from '../../../components/CodeBlock.jsx';
import Markdown from '../../../components/Markdown.jsx';
import Section from '../../../components/Section.jsx';

const SECTIONS = [
  ['statement', 'Problem'],
  ['inputFormat', 'Input'],
  ['outputFormat', 'Output'],
  ['constraints', 'Constraints'],
];

/**
 * The text of a challenge, with its examples when given. Used by the student page and
 * the administrator's view of a version.
 */
export default function ChallengeContent({ challenge, examples }) {
  return (
    <>
      {SECTIONS.map(([field, title]) => (
        <Section key={field} title={title}>
          {challenge[field] ? (
            <Markdown>{challenge[field]}</Markdown>
          ) : (
            <p className="text-sm text-muted">Not written yet.</p>
          )}
        </Section>
      ))}
      {examples && (
        <Section title="Examples">
          {examples.length === 0 && <p className="text-sm text-muted">No examples.</p>}
          <ol className="space-y-5">
            {examples.map((example, index) => (
              <li key={index} className="space-y-2">
                <h3 className="text-sm font-semibold">Example {index + 1}</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <CodeBlock label={`Input ${index + 1}`}>{example.input}</CodeBlock>
                  <CodeBlock label={`Output ${index + 1}`}>{example.output}</CodeBlock>
                </div>
                {example.explanation && <Markdown>{example.explanation}</Markdown>}
              </li>
            ))}
          </ol>
        </Section>
      )}
    </>
  );
}
