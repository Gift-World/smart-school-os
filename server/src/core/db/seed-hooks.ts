import type { DemoSeed } from './seed-context.js';
import { seedDepartments } from '../../operations/departments/seed.js';
import { seedChat } from '../../experience/chat/seed.js';
import { seedFinance } from '../../operations/finance/seed.js';
import { seedAssessments } from '../../operations/assessments/seed.js';
import { seedTimetable } from '../../operations/timetable/seed.js';
import { seedMessaging } from '../messaging/seed.js';
import { seedCampus } from '../../operations/campus/seed.js';
import { seedCalendar } from '../../operations/calendar/seed.js';
import { seedHomework } from '../../operations/homework/seed.js';
import { seedAdmissions } from '../../operations/admissions/seed.js';
import { seedNetworkSocial } from '../../intelligence/network/seed.js';
import { seedBoarding } from '../../operations/boarding/seed.js';
import { seedInventory } from '../../operations/inventory/seed.js';
import { seedPayroll } from '../../operations/payroll/seed.js';
import { seedRegistration } from '../../operations/registration/seed.js';
import { seedPapers } from '../../operations/papers/seed.js';
import { seedOpportunities } from '../../operations/opportunities/seed.js';
import { seedShowcase } from './showcase.js';

/** Module demo seeds, run in order after the core Mwangaza data exists. */
export const DEMO_SEEDS: DemoSeed[] = [seedDepartments, seedChat, seedTimetable, seedAssessments, seedFinance, seedMessaging, seedCampus, seedCalendar, seedHomework, seedAdmissions, seedNetworkSocial, seedBoarding, seedInventory, seedPayroll, seedRegistration, seedPapers, seedOpportunities, seedShowcase];
