import { clsx } from 'clsx';
import { ArrowDownRight, ArrowUpRight, Equals, Books, Briefcase, Desktop, Flask, GlobeHemisphereEast, Heart, MathOperations, Palette, Translate, Wrench } from '@phosphor-icons/react';

/** Shared pieces for showing how a class, teacher, department or learner is doing. */
export type Band = 'EE' | 'ME' | 'AE' | 'BE';
export interface Score {
  results: number;
  avgPoints: number | null;
  level: string | null;
  levelLabel: string | null;
  band: Band | null;
  change: number | null;
  beforePoints: number | null;
}
export interface Scale {
  max: number;
  levels: { code: string; label: string; points: number; band: Band }[];
}

export const CHIP: Record<Band, string> = { EE: 'bg-growth-soft text-growth', ME: 'bg-sky-soft text-brand', AE: 'bg-amber-50 text-amber-700', BE: 'bg-red-50 text-red-700' };
export const BAR: Record<Band, string> = { EE: 'bg-growth', ME: 'bg-brand', AE: 'bg-amber-500', BE: 'bg-red-500' };

export function LevelChip({ score, long }: { score: Pick<Score, 'level' | 'band' | 'levelLabel'> | null; long?: boolean }) {
  if (!score?.band) return <span className="caption-5 text-ink-faint">No results yet</span>;
  return (
    <span title={score.levelLabel ?? undefined} className={clsx('caption-3 inline-flex min-w-[3rem] shrink-0 items-center justify-center whitespace-nowrap rounded-lg px-2 py-1', CHIP[score.band])}>
      {long ? score.levelLabel : score.level}
    </span>
  );
}

/** "↗ 0.3": how far results moved. Small moves read as "Steady". */
export function Change({ change, max, words }: { change: number | null | undefined; max: number; words?: boolean }) {
  if (change == null) return null;
  const small = Math.abs(change) < max / 40;
  const up = change > 0;
  const label = small ? 'Steady' : up ? 'Going up' : 'Going down';
  return (
    <span title={label} className={clsx('caption-3 inline-flex items-center gap-0.5 whitespace-nowrap [&>svg]:h-4 [&>svg]:w-4', small ? 'text-ink-soft' : up ? 'text-growth' : 'text-red-600')}>
      {small ? <Equals weight="bold" /> : up ? <ArrowUpRight weight="bold" /> : <ArrowDownRight weight="bold" />}
      {small ? (words ? label : <span className="sr-only">{label}</span>) : <>{words && `${label} `}{Math.abs(change).toFixed(1)}</>}
    </span>
  );
}

/** A bar on the school's scale, coloured by level. */
export function ScoreBar({ score, max, className }: { score: Score | null; max: number; className?: string }) {
  return (
    <span className={clsx('block h-2.5 overflow-hidden rounded-full bg-navy/5', className)} aria-hidden>
      {score?.band && <span className={clsx('block h-full rounded-full transition-[width] duration-700 ease-out', BAR[score.band])} style={{ width: `${Math.max(4, (100 * (score.avgPoints ?? 0)) / max)}%` }} />}
    </span>
  );
}

const LOOK: [RegExp, JSX.Element, string][] = [
  [/lang|english|kiswahili/i, <Translate key="l" />, 'bg-sky-soft text-brand'],
  [/math/i, <MathOperations key="m" />, 'bg-violet-50 text-violet-700'],
  [/comput|ict|informatic/i, <Desktop key="c" />, 'bg-cyan-50 text-cyan-700'],
  [/technical|engineer|building|electr/i, <Wrench key="t" />, 'bg-orange-50 text-orange-700'],
  [/scien/i, <Flask key="s" />, 'bg-growth-soft text-growth'],
  [/human|social/i, <GlobeHemisphereEast key="h" />, 'bg-amber-50 text-amber-700'],
  [/creative|art|sport|music/i, <Palette key="a" />, 'bg-rose-50 text-rose-700'],
  [/guid|counsel|welfare/i, <Heart key="g" />, 'bg-rose-50 text-rose-700'],
  [/admin|finance|regist|office|business|hospital/i, <Briefcase key="b" />, 'bg-navy/5 text-navy'],
];
/** Each department gets its own picture, so people find theirs without reading. */
export function DepartmentIcon({ name, size = 44 }: { name: string; size?: number }) {
  const [, icon, tone] = LOOK.find(([re]) => re.test(name)) ?? [null, <Books key="x" />, 'bg-navy/5 text-navy'];
  return (
    <span className={clsx('inline-flex shrink-0 items-center justify-center rounded-2xl [&>svg]:h-[55%] [&>svg]:w-[55%]', tone)} style={{ width: size, height: size }} aria-hidden>
      {icon}
    </span>
  );
}
