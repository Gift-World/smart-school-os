import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { clsx } from 'clsx';
import { Markup, plain } from './markup';
import { paginate, type Piece, type PieceGroup } from './paginate';
import { hasParts, marksOf, numbering, pictureUrl, totalMarks, type Content, type PaperStatus, type Part, type Question, type School, type Section } from './types';
import './paper.css';

/**
 * The paper as real A4 pages. Every piece (header, question, part, a few answer lines) is first laid
 * out off screen at its true size and measured, then the pieces are dealt onto pages. The same pages
 * are shown, scaled down, beside the builder and sent to the printer at full size.
 */
export type Mode = 'paper' | 'answers';
export interface PaperInfo { id: string; title: string; subjectName: string; setterName: string | null; status: PaperStatus; school: School }

// ───── Words printed on the paper
const WORDS = {
  en: { name: 'Name', adm: 'Adm No', reg: 'Reg No', klass: 'Class', date: 'Date', subject: 'Subject', unit: 'Unit', term: 'Term', time: 'Time', total: 'Total marks', rules: 'INSTRUCTIONS', scheme: 'MARKING SCHEME', yes: 'True', no: 'False', by: 'Set by', draft: 'Draft, not approved yet', noAnswer: 'No answer written yet', page: (a: number, b: number) => `Page ${a} of ${b}`, marks: (n: number) => `${n} mark${n === 1 ? '' : 's'}` },
  sw: { name: 'Jina', adm: 'Nambari', reg: 'Nambari', klass: 'Darasa', date: 'Tarehe', subject: 'Somo', unit: 'Somo', term: 'Muhula', time: 'Muda', total: 'Jumla ya alama', rules: 'MAELEKEZO', scheme: 'MWONGOZO WA KUSAHIHISHA', yes: 'Kweli', no: 'Si kweli', by: 'Imetungwa na', draft: 'Rasimu, bado haijaidhinishwa', noAnswer: 'Jibu bado halijaandikwa', page: (a: number, b: number) => `Ukurasa ${a} wa ${b}`, marks: (n: number) => `alama ${n}` },
};
type Lang = keyof typeof WORDS;
const LETTER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const letter = (i: number) => LETTER[i];

// ───── Pieces
interface Atom extends Piece { item?: string; el: ReactElement }
type Group = PieceGroup<Atom>;

const Marks = ({ n, lang }: { n: number; lang: Lang }) => <span className="pp-marks">({WORDS[lang].marks(n)})</span>;

const Header = memo(function Header({ info, content, mode, total }: { info: PaperInfo; content: Pick<Content, 'header' | 'lang' | 'look'>; mode: Mode; total: number }) {
  const { header: h, lang, look } = content;
  const w = WORDS[lang];
  const { school } = info;
  const higher = ['university', 'college', 'tvet'].includes(school.type);
  const facts: [string, string][] = [[higher ? w.unit : w.subject, info.subjectName], [w.klass, h.classLabel], [w.term, h.term], [w.time, h.time], [w.total, total ? String(total) : '']];
  const rules = h.instructions.split('\n').map((x) => x.trim()).filter(Boolean);
  const contact = [school.phone, school.email].filter(Boolean).join('  ·  ');
  return (
    <div>
      <div className="pp-brand">
        {look.logo && school.logoUrl && <img className="pp-logo" src={school.logoUrl} alt="" onError={(e) => (e.currentTarget.style.display = 'none')} />}
        <div>
          <div className="pp-school">{school.name}</div>
          {school.motto && <div className="pp-motto">{school.motto}</div>}
          {contact && <div className="pp-contact">{contact}</div>}
        </div>
      </div>
      <div className="pp-title">{info.title}</div>
      {mode === 'answers' && <div className="pp-scheme">{w.scheme}</div>}
      <div className="pp-facts">
        {facts.filter(([, v]) => v.trim()).map(([k, v]) => <span key={k}><b>{k}</b><em>{v}</em></span>)}
      </div>
      {mode === 'paper' && h.boxes && (
        <div className="pp-boxes">
          {[w.name, higher ? w.reg : w.adm, w.klass, w.date].map((k) => <div key={k} className="pp-box">{k}<i /></div>)}
        </div>
      )}
      {mode === 'paper' && rules.length > 0 && (
        <div className="pp-rules">
          <h3>{w.rules}</h3>
          <ol>{rules.map((r, i) => <li key={i}><span><Markup text={r} /></span></li>)}</ol>
        </div>
      )}
    </div>
  );
});

const SectionHead = memo(function SectionHead({ s, marks, lang, mode }: { s: Section; marks: number; lang: Lang; mode: Mode }) {
  return (
    <div className="pp-section">
      <h2>{s.title || <span className="pp-hint">Section</span>}{marks > 0 && ` (${WORDS[lang].marks(marks)})`}</h2>
      {mode === 'paper' && s.note.trim() && <p><Markup text={s.note} /></p>}
    </div>
  );
});

const Stem = memo(function Stem({ text, no, first, marks, lang, hint }: { text: string; no: number | null; first: boolean; marks: number | null; lang: Lang; hint: boolean }) {
  return (
    <div className={clsx('pp-q', first && 'pp-first')}>
      <span className="pp-no">{no != null && `${no}.`}</span>
      <div className="pp-text">{text ? <Markup text={text} /> : hint ? <span className="pp-hint">Write the question</span> : null}</div>
      {marks != null ? <Marks n={marks} lang={lang} /> : <span />}
    </div>
  );
});

const PICTURE_WIDTH = { small: 50, medium: 90, full: 170 };
const Photo = memo(function Photo({ paperId, image }: { paperId: string; image: NonNullable<Question['image']> }) {
  // The space is known from the picture's shape, so pages do not jump when it loads.
  const width = Math.min(PICTURE_WIDTH[image.size], 120 * image.ratio);
  return <div className="pp-picture"><img src={pictureUrl(paperId, image.id)} alt="" style={{ width: `${width}mm`, maxWidth: '100%', aspectRatio: String(image.ratio) }} /></div>;
});

const Options = memo(function Options({ options, columns }: { options: string[]; columns: number }) {
  return (
    <div className="pp-options" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {options.map((o, i) => <div key={i} className="pp-option"><b>{letter(i)}.</b><span><Markup text={o} /></span></div>)}
    </div>
  );
});

const TrueFalse = ({ lang }: { lang: Lang }) => <div className="pp-tf"><span><i />{WORDS[lang].yes}</span><span><i />{WORDS[lang].no}</span></div>;

/** The right-hand side of a matching question in a mixed order that never changes for the same question. */
export function mixedOrder(id: string, n: number): number[] {
  let seed = [...id].reduce((a, ch) => (Math.imul(a, 31) + ch.charCodeAt(0)) >>> 0, 7);
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const j = (seed >>> 8) % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  // Never print the answers straight across.
  return n > 1 && order.every((x, i) => x === i) ? [...order.slice(1), order[0]] : order;
}
const usedPairs = (q: Question) => (q.pairs.some((p) => p.left.trim() || p.right.trim()) ? q.pairs.filter((p) => p.left.trim() || p.right.trim()) : q.pairs);

const Matching = memo(function Matching({ q }: { q: Question }) {
  const pairs = usedPairs(q);
  const order = mixedOrder(q.id, pairs.length);
  return (
    <div className="pp-pairs">
      {pairs.map((p, i) => [
        <span key={`l${i}`}>{i + 1}. <Markup text={p.left} /></span>,
        <i key={`m${i}`} />,
        <span key={`r${i}`}><b>{letter(i)}.</b> <Markup text={pairs[order[i]].right} /></span>,
      ])}
    </div>
  );
});

const PartText = memo(function PartText({ p, i, lang }: { p: Part; i: number; lang: Lang }) {
  return (
    <div className="pp-part">
      <span>({letter(i).toLowerCase()})</span>
      <div className="pp-text">{p.text ? <Markup text={p.text} /> : <span className="pp-hint">Write part ({letter(i).toLowerCase()})</span>}</div>
      <Marks n={p.marks} lang={lang} />
    </div>
  );
});

const Rows = memo(function Rows({ n, blank, part, last }: { n: number; blank: boolean; part: boolean; last: boolean }) {
  return <div className={clsx(part ? 'pp-part-in' : 'pp-in', last && 'pp-rows-end')}>{Array.from({ length: n }, (_, i) => <div key={i} className={blank ? 'pp-space' : 'pp-line'} />)}</div>;
});

const ROWS_AT_ONCE = 2; // lines fill a page to the bottom, and never leave one alone at the top
function rowAtoms(key: string, item: string, n: number, blank: boolean, part: boolean): Atom[] {
  const out: Atom[] = [];
  // An odd number of lines starts with three.
  for (let at = 0; at < n; ) {
    const take = Math.min(n - at, at === 0 && n % ROWS_AT_ONCE ? ROWS_AT_ONCE + 1 : ROWS_AT_ONCE);
    out.push({ key: `${key}-r${at}`, item, el: <Rows n={take} blank={blank} part={part} last={at + take >= n} /> });
    at += take;
  }
  return out;
}

/** A long passage may run over the page, so it is cut at its own paragraphs (open styles carry on). */
function paragraphs(text: string): string[] {
  if (text.length < 1200 || !text.includes('\n')) return [text];
  const open: string[] = [];
  return text.split('\n').map((line) => {
    const before = open.map((t) => `[${t}]`).join('');
    for (const m of line.matchAll(/\[(\/?)(b|i|u|sup|sub)\]/g)) {
      if (!m[1]) open.push(m[2]);
      else if (open.includes(m[2])) open.splice(open.lastIndexOf(m[2]), 1);
    }
    return before + (line || ' ');
  });
}

function questionAtoms(q: Question, no: number, c: Content, paperId: string): Atom[] {
  const parts = hasParts(q);
  const item = q.id;
  const texts = paragraphs(q.text);
  const atoms: Atom[] = texts.map((t, i) => ({
    key: `${item}-t${i}`, item, keep: i === texts.length - 1,
    el: <Stem text={t} no={i ? null : no} first={!i} marks={!parts && i === texts.length - 1 ? q.marks : null} lang={c.lang} hint={!q.image} />,
  }));
  if (q.image) atoms.push({ key: `${item}-p`, item, keep: true, el: <Photo paperId={paperId} image={q.image} /> });
  if (q.type === 'mcq') atoms.push({ key: `${item}-o`, item, el: <Options options={q.options} columns={q.columns} /> });
  if (q.type === 'truefalse') atoms.push({ key: `${item}-tf`, item, el: <TrueFalse lang={c.lang} /> });
  if (q.type === 'matching') atoms.push({ key: `${item}-m`, item, el: <Matching q={q} /> });
  if (parts)
    q.parts.forEach((p, i) => {
      atoms.push({ key: `${item}-${p.id}`, item, keep: c.look.lines && p.lines > 0, el: <PartText p={p} i={i} lang={c.lang} /> });
      if (c.look.lines) atoms.push(...rowAtoms(`${item}-${p.id}`, item, p.lines, q.space === 'blank', true));
    });
  else if (c.look.lines && (q.type === 'short' || q.type === 'long')) atoms.push(...rowAtoms(item, item, q.lines, q.space === 'blank', false));
  return atoms;
}

// ───── Marking scheme
const Answer = memo(function Answer({ text, lang }: { text: ReactNode; lang: Lang }) {
  return <div className="pp-answer">{text || <span className="pp-none">{WORDS[lang].noAnswer}</span>}</div>;
});
/** The question in short. A short one keeps its raised and lowered letters, so x² does not turn into x2. */
const brief = (text: string): ReactNode => {
  const t = plain(text).replace(/\s+/g, ' ').trim();
  return t.length > 150 ? `${t.slice(0, 147)}…` : t && <Markup text={text.trim()} />;
};
function answerText(q: Question, lang: Lang): ReactNode {
  const note = q.answer.trim() ? <Markup text={q.answer} /> : null;
  if (q.type === 'mcq') return q.correct != null && q.options[q.correct] != null ? <>{letter(q.correct)}. <Markup text={q.options[q.correct]} />{note && <> ({note})</>}</> : note;
  if (q.type === 'truefalse') return q.isTrue == null ? note : <>{q.isTrue ? WORDS[lang].yes : WORDS[lang].no}{note && <> ({note})</>}</>;
  if (q.type === 'matching') {
    const pairs = usedPairs(q);
    const order = mixedOrder(q.id, pairs.length);
    return <>{pairs.map((p, i) => <span key={i} style={{ display: 'block' }}>{i + 1} = {letter(order.indexOf(i))} (<Markup text={p.right} />)</span>)}{note}</>;
  }
  return note;
}
function answerAtoms(q: Question, no: number, c: Content): Atom[] {
  const item = q.id;
  const top = (
    <div className="pp-q pp-first">
      <span className="pp-no">{no}.</span>
      <div className="pp-text pp-brief">{brief(q.text) || '…'}</div>
      <Marks n={marksOf(q)} lang={c.lang} />
    </div>
  );
  if (!hasParts(q)) return [{ key: `${item}-a`, item, el: <>{top}<Answer text={answerText(q, c.lang)} lang={c.lang} /></> }];
  return [
    { key: `${item}-a`, item, keep: true, el: top },
    ...q.parts.map((p, i) => ({
      key: `${item}-a-${p.id}`, item,
      el: (
        <>
          <div className="pp-part"><span>({letter(i).toLowerCase()})</span><div className="pp-text pp-brief">{brief(p.text) || '…'}</div><Marks n={p.marks} lang={c.lang} /></div>
          <div style={{ marginLeft: '7.5mm' }}><Answer text={p.answer.trim() ? <Markup text={p.answer} /> : null} lang={c.lang} /></div>
        </>
      ),
    })),
  ];
}

function buildGroups(c: Content, info: PaperInfo, mode: Mode): Group[] {
  const { number, sectionMarks } = numbering(c);
  return [
    { kind: 'header', atoms: [{ key: 'header', item: 'header', el: <Header info={info} content={c} mode={mode} total={totalMarks(c)} /> }] },
    ...c.items.map((i): Group =>
      i.kind === 'section'
        ? { kind: 'section', atoms: [{ key: i.id, item: i.id, keep: true, el: <SectionHead s={i} marks={sectionMarks.get(i.id) ?? 0} lang={c.lang} mode={mode} /> }] }
        : { kind: 'question', atoms: mode === 'answers' ? answerAtoms(i, number.get(i.id)!, c) : questionAtoms(i, number.get(i.id)!, c, info.id) },
    ),
  ];
}

// ───── Measuring
const MM = 96 / 25.4;
/** Space for questions on one page (297 mm less the margins in paper.css), with a little to spare for printers. */
const ROOM = { classic: (297 - 13 - 17 - 1.5) * MM, modern: (297 - 13 - 17 - 1.5) * MM, compact: (297 - 9 - 14 - 1.5) * MM };

export function usePages(content: Content, info: PaperInfo, mode: Mode) {
  const groups = useMemo(() => buildGroups(content, info, mode), [content, info, mode]);
  const ref = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<Atom[][] | null>(null);
  const [fonts, setFonts] = useState(0);
  useEffect(() => {
    let on = true;
    const again = () => on && setFonts((n) => n + 1);
    void document.fonts?.ready.then(again);
    document.fonts?.addEventListener?.('loadingdone', again);
    const el = ref.current; // the school logo has arrived: the header may be taller
    el?.addEventListener('load', again, true);
    return () => {
      on = false;
      el?.removeEventListener('load', again, true);
      document.fonts?.removeEventListener?.('loadingdone', again);
    };
  }, []);
  const style = content.look.style;
  useLayoutEffect(() => {
    if (!ref.current) return;
    const heights = new Map<string, number>();
    ref.current.querySelectorAll<HTMLElement>('[data-atom]').forEach((el) => heights.set(el.dataset.atom!, el.getBoundingClientRect().height));
    if (!heights.get('header')) return; // not laid out just now (the print window is open)
    setPages(paginate(groups, (k) => heights.get(k) ?? 0, ROOM[style]));
  }, [groups, style, fonts]);
  const measurer = createPortal(
    <div ref={ref} aria-hidden className={`pp pp-${style} pp-measure`}>
      {groups.flatMap((g) => g.atoms).map((a) => <div key={a.key} data-atom={a.key} className="pp-atom">{a.el}</div>)}
    </div>,
    document.body,
  );
  return { pages, measurer };
}

// ───── A page
function Page({ atoms, at, of, content, info, active }: { atoms: Atom[]; at: number; of: number; content: Content; info: PaperInfo; active?: string | null }) {
  const w = WORDS[content.lang];
  return (
    <div className={`pp pp-${content.look.style} pp-page`} style={{ '--accent': info.school.primaryColor || '#000' } as CSSProperties}>
      {atoms.map((a) => <div key={a.key} data-item={a.item} className={clsx('pp-atom', !!active && a.item === active && 'pp-on')}>{a.el}</div>)}
      <div className="pp-foot">
        <span>{content.look.setBy && info.setterName ? `${w.by} ${info.setterName}` : ''}</span>
        <span>{w.page(at, of)}</span>
        <span>{info.status === 'approved' ? [info.subjectName, content.header.classLabel].filter(Boolean).join(', ') : w.draft}</span>
      </div>
    </div>
  );
}

const PAGE_W = 210 * MM;
const PAGE_H = 297 * MM;

/** The pages on screen, scaled to the space there is. */
export const PaperPages = memo(function PaperPages({ content, info, mode, active, onPick, scroller, shown }: {
  content: Content; info: PaperInfo; mode: Mode; active?: string | null; onPick?: (itemId: string) => void; scroller?: RefObject<HTMLDivElement>;
  /** Changes when the tab holding the pages opens on a phone, so they are sized at once. */
  shown?: boolean;
}) {
  const { pages, measurer } = usePages(content, info, mode);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const size = () => el.clientWidth && setWidth(el.clientWidth);
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown]);
  const ready = !!pages;
  useEffect(() => {
    // Show the question being written, moving only the pages and only when it is out of sight.
    const pane = scroller?.current;
    if (!pane || !active || !ready || pane.scrollHeight <= pane.clientHeight) return;
    const el = pane.querySelector<HTMLElement>(`[data-item="${CSS.escape(active)}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const p = pane.getBoundingClientRect();
    if (r.top < p.top + 8 || r.bottom > p.bottom - 8) pane.scrollTo({ top: pane.scrollTop + r.top - p.top - 80, behavior: 'smooth' });
  }, [active, ready, scroller]);

  const scale = width ? Math.min(1.15, width / PAGE_W) : 0;
  return (
    <div ref={box} className={clsx('pp-screen w-full', onPick && 'pp-edit')} onClick={(e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-item]')?.dataset.item;
      if (id) onPick?.(id);
    }}>
      {measurer}
      {scale > 0 && pages?.map((atoms, i) => (
        <div key={i} className="mx-auto mb-4 overflow-hidden rounded-sm bg-white shadow-card ring-1 ring-navy/10" style={{ width: PAGE_W * scale, height: PAGE_H * scale }} aria-label={`Page ${i + 1} of ${pages.length}`} role="group">
          <div style={{ transform: `scale(${scale})`, transformOrigin: '0 0', width: PAGE_W }}>
            <Page atoms={atoms} at={i + 1} of={pages.length} content={content} info={info} active={active} />
          </div>
        </div>
      ))}
    </div>
  );
});

// ───── Printing
/** Puts the full-size pages straight under <body>, waits for every picture, then opens the print window. */
export function PrintJob({ content, info, mode, onOpen, onDone }: { content: Content; info: PaperInfo; mode: Mode; onOpen: () => void; onDone: () => void }) {
  const { pages, measurer } = usePages(content, info, mode);
  const host = useMemo(() => {
    const el = document.createElement('div');
    el.id = 'paper-print';
    el.className = 'pp-sheet';
    return el;
  }, []);
  useLayoutEffect(() => {
    document.body.append(host);
    return () => host.remove();
  }, [host]);
  const opened = useRef(false);
  const opens = useRef(onOpen);
  const done = useRef(onDone);
  opens.current = onOpen;
  done.current = onDone;
  const ready = !!pages;
  useEffect(() => {
    if (!ready || opened.current) return;
    let stop = false;
    const title = document.title;
    void (async () => {
      await document.fonts?.ready;
      // A picture that cannot load must not hold the paper back for ever.
      const pictures = [...host.querySelectorAll('img')].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; })));
      await Promise.race([Promise.all(pictures), new Promise((r) => setTimeout(r, 8000))]);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (stop || opened.current) return;
      opened.current = true;
      // The name the browser suggests for the PDF.
      document.title = [info.subjectName, content.header.classLabel, info.title, mode === 'answers' ? 'marking scheme' : ''].filter(Boolean).join(' ');
      const finish = () => {
        document.title = title;
        // Phones open the print window without waiting, and it keeps reading the page for a while.
        setTimeout(() => done.current(), window.matchMedia('(pointer: fine)').matches ? 0 : 120_000);
      };
      window.addEventListener('afterprint', finish, { once: true });
      opens.current();
      window.print();
    })();
    return () => {
      stop = true;
      if (opened.current) document.title = title;
    };
  }, [ready, host, info, content, mode]);
  return (
    <>
      <style>{'@page { size: A4 portrait; margin: 0; }'}</style>
      {measurer}
      {createPortal(pages?.map((atoms, i) => <Page key={i} atoms={atoms} at={i + 1} of={pages.length} content={content} info={info} />) ?? null, host)}
    </>
  );
}
