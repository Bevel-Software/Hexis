import type { ComponentProps } from 'react';
import { cn } from '../../../lib/utils';
import { Markdown } from '../../../shared/markdown/Markdown';

type Components = NonNullable<ComponentProps<typeof Markdown>['components']>;

const components: Components = {
  // A same-page anchor (a GFM footnote reference) must scroll in place; only
  // a destination that leaves the page opens a new tab.
  a: ({ id, href, children }) => (
    <a
      id={id}
      href={href}
      {...(href?.startsWith('#') ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
    >
      {children}
    </a>
  ),
  img: ({ alt }) => <>{alt}</>,
};

// The id and class are kept: a footnote reference in the one-line view
// points at the id, and the footnote heading stays screen-reader only.
function InlineBlock({ id, className, children }: ComponentProps<'span'>) {
  return <span id={id} className={className}>{children}{' '}</span>;
}

// The one-line preview renders every block element inline, so an essay shows
// as one row of styled text instead of its full layout. Links stay links: a
// short link that fits its row never overflows, so the preview is the only
// place it exists.
const previewComponents: Components = {
  ...components,
  p: InlineBlock,
  h1: InlineBlock,
  h2: InlineBlock,
  h3: InlineBlock,
  h4: InlineBlock,
  h5: InlineBlock,
  h6: InlineBlock,
  ul: InlineBlock,
  ol: InlineBlock,
  li: InlineBlock,
  pre: InlineBlock,
  blockquote: InlineBlock,
  table: InlineBlock,
  thead: InlineBlock,
  tbody: InlineBlock,
  tr: InlineBlock,
  th: InlineBlock,
  td: InlineBlock,
  br: InlineBlock,
  hr: InlineBlock,
  // GFM footnotes arrive as a section of their own; flattened like every
  // other block, the preview keeps its one-line guarantee.
  section: InlineBlock,
};

export function ChangeRequestMarkdown({ children, preview = false }: { children: string; preview?: boolean }) {
  return (
    <Markdown
      className={cn(
        'break-words text-body text-ink prose-headings:my-1 prose-headings:text-body',
        'prose-p:my-1 prose-ul:my-1 prose-ol:my-1 prose-li:my-0 prose-pre:my-1',
        'prose-code:before:content-none prose-code:after:content-none',
        // The description sits in a blockquote; typography would add quote marks to its paragraphs.
        'prose-p:before:content-none prose-p:after:content-none',
        preview && 'truncate min-w-0 flex-1',
      )}
      components={preview ? previewComponents : components}
    >
      {children}
    </Markdown>
  );
}
