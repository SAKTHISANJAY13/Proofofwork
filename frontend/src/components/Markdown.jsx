import ReactMarkdown from 'react-markdown';

/**
 * The ONLY place challenge text is turned into markup. Safe by construction:
 * - raw HTML is never interpreted (it appears as the text that was typed);
 * - images are left out, so reading a page contacts no other server;
 * - only http(s) links work, and they open without access to this page.
 * Don't add plugins that parse HTML.
 */
const WEB_LINK = /^https?:\/\//i;
const safeUrl = (url) => (WEB_LINK.test(url) ? url : '');

const heading = (Tag, className) =>
  function Heading({ children }) {
    return <Tag className={className}>{children}</Tag>;
  };

// Headings start below the page's own (h1) and its section titles (h2).
const COMPONENTS = {
  h1: heading('h3', 'text-base font-semibold'),
  h2: heading('h3', 'text-base font-semibold'),
  h3: heading('h4', 'text-sm font-semibold'),
  h4: heading('h4', 'text-sm font-semibold'),
  h5: heading('h4', 'text-sm font-semibold'),
  h6: heading('h4', 'text-sm font-semibold'),
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-accent underline">
        {children}
      </a>
    ) : (
      <span>{children}</span>
    ),
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children, start }) => (
    <ol start={start} className="list-decimal space-y-1 pl-5">
      {children}
    </ol>
  ),
  blockquote: ({ children }) => (
    <blockquote className="border-l-2 border-line pl-3 text-muted">{children}</blockquote>
  ),
  pre: ({ children }) => (
    // Scrollable, so reachable from the keyboard.
    <pre
      tabIndex={0}
      className="overflow-x-auto rounded-md border border-line bg-canvas p-3 text-xs [&>code]:bg-transparent [&>code]:p-0"
    >
      {children}
    </pre>
  ),
  code: ({ children }) => (
    <code className="rounded bg-canvas px-1 py-0.5 font-mono text-[0.9em] break-words">
      {children}
    </code>
  ),
};

export default function Markdown({ children, className = '' }) {
  return (
    <div className={`space-y-3 text-sm leading-relaxed break-words ${className}`}>
      <ReactMarkdown disallowedElements={['img']} urlTransform={safeUrl} components={COMPONENTS}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
