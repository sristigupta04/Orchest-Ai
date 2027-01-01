import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const text = (Tag: 'h3' | 'h4' | 'h5') =>
  function Heading({ children }: { children?: React.ReactNode }) {
    return <Tag className="mt-4 text-sm font-semibold text-slate-900 first:mt-0">{children}</Tag>;
  };

const COMPONENTS: Components = {
  // The page has its own h1 and h2.
  h1: text('h3'),
  h2: text('h3'),
  h3: text('h4'),
  h4: text('h5'),
  h5: text('h5'),
  h6: text('h5'),
  // An agent can repeat an image address from a web page, and loading it would tell that site what the agent knows.
  img: ({ alt, src }) => <span className="text-slate-500">[Image{alt ? `: ${alt}` : ''}{typeof src === 'string' ? `, ${src}` : ''}]</span>,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="break-words font-medium text-ocean-700 underline hover:text-ocean-800">
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  ),
  ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
  ol: ({ children, start }) => <ol start={start} className="list-decimal space-y-1 pl-5">{children}</ol>,
  blockquote: ({ children }) => <blockquote className="border-l-2 border-slate-300 pl-3 text-slate-600">{children}</blockquote>,
  code: ({ children }) => <code className="break-words rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800">{children}</code>,
  pre: ({ children }) => (
    <pre tabIndex={0} className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div tabIndex={0} role="region" aria-label="Table" className="overflow-x-auto">
      <table className="w-full text-left text-sm [&_td]:border-t [&_td]:border-slate-200 [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-1.5 [&_th]:font-medium">{children}</table>
    </div>
  ),
};

/** The text of an agent, with its Markdown. HTML in it is shown as text and never runs. */
export function Answer({ children }: { children: string }) {
  return (
    <div className="space-y-3 break-words text-sm leading-relaxed text-slate-800">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
