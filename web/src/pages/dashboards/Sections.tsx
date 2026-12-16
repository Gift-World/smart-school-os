import { Link } from 'react-router-dom';
import { useApi } from '../../lib/hooks';
import { useAuth } from '../../lib/auth';
import { fmtNum, pct } from '../../lib/format';
import { useT, useLocalTerms, type Key } from '../../lib/i18n';
import { Progress } from '../../components/ui';

interface Section { key: string; label: string; classes: number; learners: number; marked: number; present: number; registersDue: number; teachers: number }

/**
 * A school that runs more than one section sees each on its own line: primary apart from senior.
 * The numbers above and below these cards stay for the whole institution.
 */
export function SectionCards() {
  const { can, me } = useAuth();
  const t = useT();
  const w = useLocalTerms();
  const many = (me?.institution?.sections?.length ?? 0) > 1;
  const { data } = useApi<{ sections: Section[] }>(many && can('insights.view', 'attendance.view') ? '/sections/today' : null, { live: true });
  if (!data || data.sections.length < 2) return null;
  return (
    <section aria-labelledby="sections">
      <h2 id="sections" className="body-4 mb-2 px-1">{t('sec.title')}</h2>
      <ul className="grid grid-cols-2 gap-3 [&>li:last-child:nth-child(odd)]:col-span-2">
        {data.sections.map((s) => {
          const rate = pct(s.present, s.marked);
          return (
            <li key={s.key}>
              <Link to={`/app/classes?section=${s.key}`} className="card flex h-full flex-col p-4 transition duration-300 ease-out hover:border-brand/30">
                <p className="caption-3">{t(`sec.${s.key}` as Key)}</p>
                <p className="heading-6 mt-1 whitespace-nowrap">{fmtNum(s.learners)} <span className="caption-5 text-ink-soft">{s.learners === 1 ? w.learner : w.learners}</span></p>
                <p className="caption-5 mt-1 text-ink-soft">{rate == null ? t('sec.noRegister') : t('sec.present', { n: rate })}</p>
                <div className="mt-auto pt-2"><Progress value={rate ?? 0} tone={rate == null || rate >= 85 ? 'ok' : 'warn'} /></div>
                {s.registersDue > 0 && rate != null && <p className="caption-5 mt-1.5 text-warn">{t('sec.due', { count: s.registersDue })}</p>}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
