import type { Tx } from '../../core/db/client.js';
import { can, type TenantAuth } from '../../core/identity/context.js';
import { subjectsILead } from '../departments/service.js';

/**
 * Who may do what with an exam paper. This is the only place that decides.
 *
 *   draft, changes_requested   only the teacher it is given to
 *   submitted                  that teacher may read it or take it back; reviewers read and decide
 *   approved                   that teacher and reviewers read and print; nobody edits
 *
 * Reviewers lead the subject's department, or hold exams.manage or assessments.manage.
 */
export type PaperStatus = 'draft' | 'submitted' | 'changes_requested' | 'approved';

export interface PaperFacts {
  status: PaperStatus;
  subjectId: string;
  /** User account of the teacher the paper is given to (null when that person has left). */
  setterUserId: string | null;
  createdBy: string | null;
  questionCount: number;
}

export interface Viewer {
  userId: string;
  /** Holds exams.manage or assessments.manage. */
  manager: boolean;
  leads: Set<string>;
}

export interface PaperAccess {
  isSetter: boolean;
  reviewer: boolean;
  /** Open it: questions, answers, pictures, and the list of who opened it. */
  read: boolean;
  edit: boolean;
  submit: boolean;
  withdraw: boolean;
  print: boolean;
  approve: boolean;
  askChanges: boolean;
  /** Give it to another teacher (never to yourself: see the reassign route). */
  reassign: boolean;
  remove: boolean;
  /** Shows in the person's list at all, opened or locked. */
  listed: boolean;
}

export async function paperViewer(tx: Tx, auth: TenantAuth): Promise<Viewer> {
  return { userId: auth.user.id, manager: can(auth, 'exams.manage', 'assessments.manage'), leads: new Set(await subjectsILead(tx, auth)) };
}

export function paperAccess(v: Viewer, p: PaperFacts): PaperAccess {
  const isSetter = !!p.setterUserId && p.setterUserId === v.userId;
  const reviewer = v.manager || v.leads.has(p.subjectId);
  const writing = p.status === 'draft' || p.status === 'changes_requested';
  const read = isSetter || (reviewer && !writing);
  // Nobody approves their own paper just because they head the department.
  const decides = reviewer && (!isSetter || v.manager);
  return {
    isSetter,
    reviewer,
    read,
    edit: isSetter && writing,
    submit: isSetter && writing,
    withdraw: isSetter && p.status === 'submitted',
    print: read,
    approve: decides && p.status === 'submitted',
    askChanges: decides && (p.status === 'submitted' || p.status === 'approved'),
    reassign: reviewer && writing,
    remove: writing && (isSetter || (reviewer && p.createdBy === v.userId && p.questionCount === 0)),
    listed: isSetter || reviewer,
  };
}
