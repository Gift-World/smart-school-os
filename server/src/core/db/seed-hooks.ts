import type { DemoSeed } from './seed-context.js';
import { seedFinance } from '../../operations/finance/seed.js';
import { seedAssessments } from '../../operations/assessments/seed.js';
import { seedTimetable } from '../../operations/timetable/seed.js';
import { seedMessaging } from '../messaging/seed.js';

/** Module demo seeds, run in order after the core Mwangaza data exists. */
export const DEMO_SEEDS: DemoSeed[] = [seedTimetable, seedAssessments, seedFinance, seedMessaging];
