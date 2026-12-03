import { can } from '../../core/identity/context.js';
import type { AssistantContext, Source } from './types.js';
import { canOpen } from './pages.js';
import { plural } from './format.js';

/** "3 things to act on today" for leaders, built from insights, cover and leave. */
export interface BriefItem {
  key: string;
  title: string;
  detail: string;
  severity: 1 | 2 | 3;
  href: string | null;
  owner?: string;
}

const CATEGORY_PAGE: Record<string, string> = {
  attendance: '/app/attendance',
  staffing: '/app/timetable/cover',
  setup: '/app/setup',
  academics: '/app/assessments',
  finance: '/app/finance',
};

export async function buildBrief(ctx: AssistantContext): Promise<{ items: BriefItem[]; total: number; sources: Source[] }> {
  const items: BriefItem[] = [];
  const href = (h: string | null | undefined) => (h && (canOpen(ctx.auth, h) || h === '/app/setup') ? h : null);
  if (can(ctx.auth, 'timetable.manage')) {
    const r = await ctx.tools.call('cover_day');
    if (r.ok) {
      const need = (r.data.lessons as any[]).filter((l) => !l.cover);
      if (need.length)
        items.push({
          key: 'cover_needed',
          title: `${plural(need.length, 'lesson')} still need${need.length === 1 ? 's' : ''} cover today`,
          detail: `${[...new Set(need.map((l) => l.teacherName))].join(', ')} ${new Set(need.map((l) => l.teacherName)).size === 1 ? 'is' : 'are'} away. Assign cover before the first affected lesson at ${need.map((l) => l.startsAt).sort()[0]}.`,
          severity: 3,
          href: href('/app/timetable/cover'),
        });
    }
  }
  if (can(ctx.auth, 'insights.view')) {
    const r = await ctx.tools.call('principal_dashboard', {}, { source: 'Insights · today' });
    if (r.ok)
      for (const i of r.data.insights as any[]) {
        if (i.status !== 'open') continue;
        // The same problem can come from the cover planner and from an insight: say it once.
        if ((i.key === 'cover_suggestions' || i.key === 'lessons_uncovered') && items.some((x) => x.key === 'cover_needed')) continue;
        if (i.key === 'approvals_waiting' && can(ctx.auth, 'leave.manage')) continue; // reported below with names
        items.push({ key: i.key, title: i.title, detail: i.action, severity: i.severity, owner: i.responsible, href: href(i.data?.find((d: any) => d.href)?.href ?? CATEGORY_PAGE[i.category]) });
      }
  }
  if (can(ctx.auth, 'leave.manage')) {
    const r = await ctx.tools.call('leave_requests', { status: 'pending' });
    if (r.ok && r.data.length) {
      const soon = (r.data as any[]).filter((l) => l.startsOn <= ctx.today.slice(0, 8) + '31');
      items.push({
        key: 'leave_pending',
        title: `${plural(r.data.length, 'leave request')} waiting for a decision`,
        detail: `${(r.data as any[]).slice(0, 3).map((l) => l.staffName).join(', ')}. Decide early so cover can be planned.`,
        severity: soon.length ? 2 : 1,
        href: href('/app/leave'),
      });
    }
  }
  items.sort((a, b) => b.severity - a.severity);
  return { items: items.slice(0, 3), total: items.length, sources: ctx.tools.sources };
}
