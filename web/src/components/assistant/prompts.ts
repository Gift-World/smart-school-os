import type { Me } from '../../lib/auth';
import type { Terms } from '../../lib/terms';

export type AssistantRole = 'leader' | 'teacher' | 'bursar' | 'parent' | 'learner' | 'driver' | 'staff';

export function assistantRole(me: Me | null): AssistantRole {
  const p = new Set(me?.permissions ?? []);
  const dash = me?.activeRole?.dashboard;
  if (dash === 'parent' && p.has('children.view')) return 'parent';
  if (dash === 'student' && p.has('self.view')) return 'learner';
  if (p.has('insights.view')) return 'leader';
  if (p.has('finance.view') || p.has('finance.collect')) return 'bursar';
  if (p.has('attendance.record')) return 'teacher';
  if (p.has('transport.operate')) return 'driver';
  return 'staff';
}

/** Starter prompts that fit the person's role and the institution's words. */
export function starterPrompts(role: AssistantRole, t: Terms): string[] {
  switch (role) {
    case 'leader':
      return ['What needs my attention today?', `Which ${t.learners} are absent today?`, 'Which lessons need cover?', 'How much did we collect this week?', 'Draft an announcement about sports day on Friday', 'Show pending leave requests'];
    case 'teacher':
      return [`Take my ${t.register}`, `Who is absent in my ${t.klass} today?`, "What's on my timetable today?", `Which of my ${t.learners} need follow up?`];
    case 'bursar':
      return ['How much did we collect this week?', 'Who owes the most?', 'Send fee reminders to Grade 6', 'Open fees & payments'];
    case 'parent':
      return ['How are my children doing?', 'What is the fee balance?', `Show the ${t.reportCard}`, "What's coming up at school?"];
    case 'learner':
      return ['How is my attendance?', `Show my ${t.reportCard}`, "What's on my calendar?", 'Latest announcements'];
    case 'driver':
      return ['Open transport', "What's on my calendar?", 'Latest announcements'];
    default:
      return ["What's on my calendar?", 'Latest announcements', 'Open leave'];
  }
}
