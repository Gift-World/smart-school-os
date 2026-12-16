import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { TextB, TextItalic, TextSubscript, TextSuperscript, TextUnderline } from '@phosphor-icons/react';
import { fillBox, readBox } from './markup';

/** The editable box used last, so the toolbar knows where to type. */
let lastBox: HTMLElement | null = null;

/** A text box that shows bold, powers and so on as they will print. Keeps our own markup, never HTML. */
export function RichText({ value, onChange, label, placeholder, multiline = true, className, autoFocus, onPicture, maxLength = 4000 }: {
  value: string; onChange: (v: string) => void; label: string; placeholder?: string; multiline?: boolean; className?: string; autoFocus?: boolean; onPicture?: (f: File) => void; maxLength?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    // Only when the text changed somewhere else (undo, another copy): never while typing, or the cursor jumps.
    if (!box.current || shown.current === value) return;
    fillBox(box.current, value);
    shown.current = value;
  }, [value]);
  useEffect(() => {
    if (!autoFocus || !box.current) return;
    box.current.focus({ preventScroll: true });
  }, [autoFocus]);
  useEffect(() => () => { if (lastBox === box.current) lastBox = null; }, []);

  const read = () => {
    const el = box.current!;
    let next = readBox(el);
    if (next.length > maxLength) {
      next = shown.current ?? '';
      fillBox(el, next);
      caretToEnd(el);
    }
    shown.current = next;
    onChange(next);
  };
  return (
    <div
      ref={box}
      role="textbox"
      aria-label={label}
      aria-multiline={multiline}
      contentEditable
      suppressContentEditableWarning
      spellCheck
      data-placeholder={placeholder}
      data-empty={value === '' || undefined}
      onFocus={() => {
        lastBox = box.current;
        // Plain <b> and <i>, not styled spans.
        document.execCommand('styleWithCSS', false, 'false');
      }}
      onInput={read}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        if (multiline) lineBreak();
      }}
      onDrop={(e) => e.preventDefault()}
      onPaste={(e) => {
        const picture = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'));
        const text = e.clipboardData.getData('text/plain');
        e.preventDefault();
        if (picture && !text) return onPicture?.(picture);
        // Text comes in plain: no fonts or colours from Word or a website.
        text.replace(/\r/g, '').split('\n').forEach((line, i) => {
          if (i && multiline) lineBreak();
          else if (i) document.execCommand('insertText', false, ' ');
          if (line) document.execCommand('insertText', false, line);
        });
      }}
      className={clsx('input rich min-h-[44px] whitespace-pre-wrap break-words py-2.5', className)}
    />
  );
}

/** One <br>, the same in every browser. */
const lineBreak = () => document.execCommand('insertLineBreak') || document.execCommand('insertHTML', false, '<br>');

function caretToEnd(el: HTMLElement) {
  const r = document.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  const s = window.getSelection();
  s?.removeAllRanges();
  s?.addRange(r);
}

const SYMBOLS = ['×', '÷', '√', '°', 'π', '½', '¼', '²', '³', '±', '≤', '≥', '≠', '→', 'Δ', '∠', '∞'];
const STYLES: [string, string, ReactNode][] = [
  ['bold', 'Bold', <TextB key="b" />],
  ['italic', 'Italic', <TextItalic key="i" />],
  ['underline', 'Underline', <TextUnderline key="u" />],
  ['superscript', 'Raised, like x²', <TextSuperscript key="p" />],
  ['subscript', 'Lowered, like H₂O', <TextSubscript key="s" />],
];

/** Bold, powers and maths signs for whichever box of this question is being typed in. */
export function FormatBar({ root }: { root: React.RefObject<HTMLElement> }) {
  const [signs, setSigns] = useState(false);
  const run = (command: string, value?: string) => {
    const inside = lastBox && root.current?.contains(lastBox) ? lastBox : root.current?.querySelector<HTMLElement>('[contenteditable]');
    if (!inside) return;
    if (document.activeElement !== inside) {
      inside.focus({ preventScroll: true });
      caretToEnd(inside);
    }
    document.execCommand(command, false, value);
  };
  // Keeps the cursor and the phone keyboard where they are.
  const hold = (e: React.SyntheticEvent) => e.preventDefault();
  const key = 'flex h-10 min-w-[40px] items-center justify-center rounded-lg text-ink-soft transition duration-300 ease-out hover:bg-navy/5 hover:text-ink [&>svg]:h-[18px] [&>svg]:w-[18px]';
  return (
    <div role="toolbar" aria-label="Text style" className="rounded-xl bg-surface-sunken p-1">
      <div className="flex items-center">
        {STYLES.map(([command, name, icon]) => (
          <button key={command} type="button" title={name} aria-label={name} onMouseDown={hold} onClick={() => run(command)} className={key}>{icon}</button>
        ))}
        <button type="button" onMouseDown={hold} onClick={() => setSigns(!signs)} aria-expanded={signs} className={clsx(key, 'ml-auto px-3 text-sm font-semibold', signs && 'bg-white text-brand shadow-card')}>
          <span aria-hidden>√ π ×</span>
          <span className="sr-only">Maths signs</span>
        </button>
      </div>
      {signs && (
        <div className="mt-1 flex flex-wrap border-t border-surface-line pt-1">
          {SYMBOLS.map((s) => (
            <button key={s} type="button" aria-label={`Add ${s}`} onMouseDown={hold} onClick={() => run('insertText', s)} className={clsx(key, 'text-base font-medium')}>{s}</button>
          ))}
        </div>
      )}
    </div>
  );
}
