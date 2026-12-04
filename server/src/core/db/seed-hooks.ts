import type { DemoSeed } from './seed-context.js';
import { seedFinance } from '../../operations/finance/seed.js';
import { seedAssessments } from '../../operations/assessments/seed.js';
import { seedTimetable } from '../../operations/timetable/seed.js';
import { seedMessaging } from '../messaging/seed.js';
import { seedCampus } from '../../operations/campus/seed.js';
import { seedCalendar } from '../../operations/calendar/seed.js';
import { seedHomework } from '../../operations/homework/seed.js';
import { seedAdmissions } from '../../operations/admissions/seed.js';
import { seedNetworkSocial } from '../../intelligence/network/seed.js';

/** Module demo seeds, run in order after the core Mwangaza data exists. */
export const DEMO_SEEDS: DemoSeed[] = [seedTimetable, seedAssessments, seedFinance, seedMessaging, seedCampus, seedCalendar, seedHomework, seedAdmissions, seedNetworkSocial];
