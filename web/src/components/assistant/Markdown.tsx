import { Fragment, type ReactNode } from 'react';

/**
 * Markdown-light: paragraphs, "- " bullets, numbered lines, **bold** and internal links
 * [label](/app/...) rendered as in-app buttons. Everything else is plain text (no HTML).
 */
const INLINE = /(\*\*[^*]+\*\*|\[[^\]]+\]\(\/[^)\s]*\))/g;

function inline(text: string, onLink: (path: string) => void): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (!part) return null;
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i} className="font-semibold text-ink">{part.slice(2, -2)}</strong>;
    const m = part.match(/^\[([^\]]+)\]\((\/[^)\s]*)\)$/);
    if (m)
      return (
        <button key={i} type="button" onClick={() => onLink(m[2])} className="font-semibold text-brand underline decoration-brand/30 underline-offset-2 transition duration-300 ease-out hover:decoration-brand">
          {m[1]}
        </button>
      );
    return <Fragment key={i}>{part}</Fragment>;
  });
}

export function Markdown({ text, onLink }: { text: string; onLink: (path: string) => void }) {
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (!bullets.length) return;
    const items = bullets;
    blocks.push(
      <ul key={`ul${blocks.length}`} className="my-1.5 space-y-1 pl-4">
        {items.map((b, i) => (
          <li key={i} className="list-disc marker:text-ink-faint">{inline(b, onLink)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    if (/^\s*- /.test(line)) {
      bullets.push(line.replace(/^\s*- /, ''));
      continue;
    }
    flush();
    if (!line.trim()) continue;
    blocks.push(
      <p key={`p${blocks.length}`} className={/^\s{2,}/.test(line) ? 'pl-4' : 'mt-1.5 first:mt-0'}>
        {inline(line.trim(), onLink)}
      </p>,
    );
  }
  flush();
  return <div className="body-6 break-words text-ink-soft">{blocks}</div>;
}
