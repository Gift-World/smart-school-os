import { useEffect, useRef, type ReactNode } from 'react';
import { clsx } from 'clsx';
import './landing.css';

/**
 * Pointer driven 3D tilt. Writes --rx/--ry on `target` while the pointer moves over
 * `area` (defaults to target). Off for touch screens and reduced motion.
 */
export function useTilt<T extends HTMLElement>(max = 6) {
  const area = useRef<T>(null);
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const a = area.current;
    const t = target.current;
    if (!a || !t) return;
    const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!fine || reduce) return;
    let frame = 0;
    let x = 0;
    let y = 0;
    const apply = () => {
      frame = 0;
      t.style.setProperty('--ry', `${(x * max).toFixed(2)}deg`);
      t.style.setProperty('--rx', `${(-y * max).toFixed(2)}deg`);
    };
    const move = (e: PointerEvent) => {
      const r = a.getBoundingClientRect();
      x = ((e.clientX - r.left) / r.width - 0.5) * 2;
      y = ((e.clientY - r.top) / r.height - 0.5) * 2;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const leave = () => {
      x = 0;
      y = 0;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    a.addEventListener('pointermove', move);
    a.addEventListener('pointerleave', leave);
    return () => {
      a.removeEventListener('pointermove', move);
      a.removeEventListener('pointerleave', leave);
      cancelAnimationFrame(frame);
    };
  }, [max]);
  return { area, target };
}

/** A tilting wrapper for product screenshots outside the hero. */
export function Tilt({ children, className, max = 5 }: { children: ReactNode; className?: string; max?: number }) {
  const { area, target } = useTilt<HTMLDivElement>(max);
  return (
    <div ref={area} className={clsx('lp-scene', className)}>
      <div ref={target} className="lp-tilt lp-3d">{children}</div>
    </div>
  );
}

export function Laptop({ children, className, url = 'Owlbrain · Mwangaza Comprehensive' }: { children: ReactNode; className?: string; url?: string }) {
  return (
    <figure className={clsx('relative', className)}>
      <div className="rounded-[20px] bg-navy-800 p-2 shadow-pop ring-1 ring-white/10">
        <div className="overflow-hidden rounded-xl bg-surface-sunken">
          <div className="flex items-center gap-2 border-b border-surface-line bg-white px-3 py-2" aria-hidden>
            <span className="flex gap-1">
              <span className="h-2 w-2 rounded-full bg-[#F87171]" />
              <span className="h-2 w-2 rounded-full bg-[#FBBF24]" />
              <span className="h-2 w-2 rounded-full bg-[#4ADE80]" />
            </span>
            <span className="caption-5 mx-auto truncate rounded-md bg-surface-sunken px-3 py-0.5 text-ink-faint">{url}</span>
          </div>
          {children}
        </div>
      </div>
      <div className="mx-auto h-3 w-[92%] rounded-b-2xl bg-[#CBD3E1] shadow-card" aria-hidden />
    </figure>
  );
}

export function Phone({ children, className, dark }: { children: ReactNode; className?: string; dark?: boolean }) {
  return (
    <figure className={clsx('relative w-[248px] shrink-0 rounded-[40px] bg-navy p-2 shadow-pop ring-1 ring-white/15', className)}>
      <div className={clsx('relative overflow-hidden rounded-[32px]', dark ? 'bg-navy-800 text-white' : 'bg-surface-sunken text-ink')}>
        <div className="flex items-center justify-between px-6 pb-1 pt-3" aria-hidden>
          <span className="caption-3 tabular-nums">7:42</span>
          <span className="h-5 w-20 rounded-full bg-navy" />
          <span className="flex items-end gap-0.5">
            {[2, 3, 4, 5].map((h) => (
              <span key={h} className={clsx('w-[3px] rounded-sm', dark ? 'bg-white' : 'bg-ink')} style={{ height: h * 2 }} />
            ))}
          </span>
        </div>
        {children}
      </div>
    </figure>
  );
}
