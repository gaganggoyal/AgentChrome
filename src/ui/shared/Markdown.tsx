// Assistant text as Markdown, safely: raw HTML is dropped, and images are never loaded, because a
// model steered by a malicious page could put private data in an image URL and the panel would
// send it the moment it rendered (spec 13). Links open in a new tab and show where they go.

import ReactMarkdown, { type Components } from 'react-markdown';

const components: Components = {
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer" title={href}>
      {children}
    </a>
  ),
  img: ({ alt, src }) => (
    <span className="text-zinc-500" title={typeof src === 'string' ? src : undefined}>
      [image{alt ? `: ${alt}` : ''}]
    </span>
  ),
};

export function Markdown({ text }: { text: string }) {
  return (
    <div className="md break-words">
      <ReactMarkdown components={components} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  );
}
