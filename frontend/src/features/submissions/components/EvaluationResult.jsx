import CodeBlock from '../../../components/CodeBlock.jsx';
import Detail from '../../../components/Detail.jsx';
import Section from '../../../components/Section.jsx';
import VerdictBadge from '../../../components/VerdictBadge.jsx';
import { describeCrash, formatMemory, formatTime, testsPassed } from '../results.js';

function PublicTest({ test }) {
  const failed = test.verdict !== 'ACCEPTED';
  return (
    <li className="space-y-2 py-3 first:pt-0 last:pb-0">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-medium">Example {test.number}</span>
        <VerdictBadge verdict={test.verdict} />
        {test.cpuTimeMs !== null && (
          <span className="text-xs text-muted">
            {formatTime(test.cpuTimeMs)} · {formatMemory(test.memoryKb)}
          </span>
        )}
      </p>
      {test.outputTooLarge && (
        <p className="text-sm text-muted">It printed more than the output limit.</p>
      )}
      {test.output !== null && (
        // Open where something is wrong, so the difference is in view.
        <details open={failed}>
          <summary className="cursor-pointer text-sm text-accent">
            Your output for example {test.number}
          </summary>
          <div className="mt-2 space-y-1">
            <CodeBlock label={`Output for example ${test.number}`}>{test.output}</CodeBlock>
            {test.outputTruncated && (
              <p className="text-xs text-muted">Only the beginning is shown.</p>
            )}
          </div>
        </details>
      )}
    </li>
  );
}

/** What the evaluation found. Hidden tests appear only as counts. */
export default function EvaluationResult({ submission }) {
  const { evaluation, verdict } = submission;
  const { publicTests, hiddenTests, firstFailure, runtimeError, compileOutput } = evaluation;
  const compiled = verdict !== 'COMPILATION_ERROR';

  return (
    <Section title="Result">
      <div className="space-y-5">
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Detail label="Tests">
            {testsPassed(submission.testsPassed, submission.testsTotal)}
          </Detail>
          {evaluation.cpuTimeMs !== null && (
            <Detail label="Time">{formatTime(evaluation.cpuTimeMs)}</Detail>
          )}
          {evaluation.memoryKb !== null && (
            <Detail label="Memory">{formatMemory(evaluation.memoryKb)}</Detail>
          )}
          <Detail label="Compiler">{evaluation.compiler}</Detail>
        </dl>
        {evaluation.cpuTimeMs !== null && (
          <p className="text-xs text-muted">
            Time and memory are the largest over the examples. Hidden tests aren’t measured here.
          </p>
        )}

        {compileOutput && <CodeBlock label="Compiler messages">{compileOutput}</CodeBlock>}
        {runtimeError && <p className="text-sm">{describeCrash(runtimeError)}</p>}

        {compiled && (
          <>
            {publicTests.length > 0 && (
              <ul aria-label="Example tests" className="divide-y divide-line">
                {publicTests.map((test) => (
                  <PublicTest key={test.number} test={test} />
                ))}
              </ul>
            )}
            {hiddenTests.total > 0 && (
              <div className="space-y-1 border-t border-line pt-4">
                <p className="text-sm font-medium">
                  Hidden tests: {hiddenTests.passed} of {hiddenTests.total} passed
                </p>
                <p className="text-sm text-muted">
                  {firstFailure?.visibility === 'HIDDEN' &&
                    'The first failure was on a hidden test. '}
                  Their inputs and outputs aren’t shown.
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </Section>
  );
}
