import { useState } from 'react';
import Markdown from '../../../../components/Markdown.jsx';
import TextArea from '../../../../components/TextArea.jsx';

/** A Markdown text box with a preview of what students will see. */
export default function MarkdownField({ id, label, value, ...props }) {
  const [preview, setPreview] = useState(false);
  return (
    <div className="space-y-2">
      <TextArea
        id={id}
        label={label}
        value={value}
        rows={label === 'Problem' ? 10 : 4}
        hint="Markdown: **bold**, lists, `code` and links."
        {...props}
      />
      <button
        type="button"
        aria-expanded={preview}
        aria-controls={`${id}-preview`}
        aria-label={`${preview ? 'Hide' : 'Show'} the ${label.toLowerCase()} preview`}
        onClick={() => setPreview(!preview)}
        className="text-xs text-accent hover:underline pointer-coarse:min-h-11"
      >
        {preview ? 'Hide preview' : 'Preview'}
      </button>
      <div id={`${id}-preview`} hidden={!preview}>
        {preview && (
          <div className="rounded-md border border-line bg-canvas p-3">
            {value.trim() ? (
              <Markdown>{value}</Markdown>
            ) : (
              <p className="text-sm text-muted">Nothing to preview.</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
