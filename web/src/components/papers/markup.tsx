import { createElement, Fragment, type ReactNode } from 'react';

/**
 * Our own small markup: [b] [i] [u] [sup] [sub], new lines, and ____ for a gap to fill in.
 * It is only ever turned into React text and a fixed set of tags, so nothing typed can run as code.
 */
const TAGS = ['b', 'i', 'u', 'sup', 'sub'] as const;
type Tag = (typeof TAGS)[number];
const TOKEN = /\[(\/?)(b|i|u|sup|sub)\]/g;
const ELEMENT: Record<Tag, string> = { b: 'strong', i: 'em', u: 'u', sup: 'sup', sub: 'sub' };

export interface Leaf { text: string; tags: Tag[] }
/** Text runs with the tags around them. Unmatched tags are ignored. */
export function parseMarkup(source: string): Leaf[] {
  const out: Leaf[] = [];
  const open: Tag[] = [];
  let at = 0;
  const push = (text: string) => text && out.push({ text, tags: [...open] });
  for (const m of source.matchAll(TOKEN)) {
    push(source.slice(at, m.index));
    at = m.index! + m[0].length;
    const tag = m[2] as Tag;
    if (!m[1]) {
      if (!open.includes(tag)) open.push(tag);
    } else if (open.includes(tag)) open.splice(open.lastIndexOf(tag), 1);
  }
  push(source.slice(at));
  return out;
}

export const plain = (source: string) => source.replace(TOKEN, '');

function words(text: string, key: string): ReactNode {
  return text.split(/(_{3,}|\n)/).map((s, i) => {
    if (s === '\n') return <br key={key + i} />;
    // A gap learners write in: longer rows of underscores make a longer gap.
    if (/^_{3,}$/.test(s)) return <span key={key + i} className="pp-gap" style={{ width: `${Math.min(60, Math.max(22, s.length * 5))}mm` }} />;
    return s;
  });
}

export function Markup({ text }: { text: string }) {
  return (
    <>
      {parseMarkup(text).map((leaf, i) => (
        <Fragment key={i}>{leaf.tags.reduceRight<ReactNode>((child, tag) => createElement(ELEMENT[tag], null, child), words(leaf.text, `${i}-`))}</Fragment>
      ))}
    </>
  );
}

// ───── Between the markup and an editable box
/** Fills an editable box with real nodes (never innerHTML). */
export function fillBox(box: HTMLElement, source: string) {
  box.replaceChildren();
  for (const leaf of parseMarkup(source)) {
    leaf.text.split('\n').forEach((line, i) => {
      if (i) box.append(document.createElement('br'));
      if (!line) return;
      let node: Node = document.createTextNode(line);
      for (const tag of [...leaf.tags].reverse()) {
        const el = document.createElement(tag);
        el.append(node);
        node = el;
      }
      box.append(node);
    });
  }
  // A last empty line needs something to stand on, or the browser hides it.
  if (source.endsWith('\n')) box.append(document.createElement('br'));
}

const NAMES: Record<string, Tag> = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', U: 'u', SUP: 'sup', SUB: 'sub' };
/** Reads an editable box back into markup. Anything that is not one of our tags becomes plain text. */
export function readBox(box: HTMLElement): string {
  let out = '';
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      // Words that happen to look like one of our tags stay words.
      out += (node.textContent ?? '').replace(/ /g, ' ').replace(/\n/g, ' ').replace(/\[(?=\/?(?:b|i|u|sup|sub)\])/g, '[​');
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.tagName === 'BR') {
      out += '\n';
      return;
    }
    const block = node !== box && /^(DIV|P|LI)$/.test(node.tagName);
    if (block && out && !out.endsWith('\n')) out += '\n';
    const tag = NAMES[node.tagName];
    const start = out.length;
    if (tag) out += `[${tag}]`;
    const empty = out.length;
    node.childNodes.forEach(walk);
    if (tag) out = out.length === empty ? out.slice(0, start) : `${out}[/${tag}]`;
    if (block && node.nextSibling && !out.endsWith('\n')) out += '\n';
  };
  box.childNodes.forEach(walk);
  // Browsers keep one <br> at the end of a box so the cursor has a line to sit on.
  return box.lastChild instanceof HTMLElement && box.lastChild.tagName === 'BR' ? out.replace(/\n$/, '') : out;
}
