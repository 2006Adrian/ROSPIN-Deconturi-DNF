/**
 * Official ROSPIN project catalog + backward-compatible G0 demo project codes
 * (V1 §§1, 3.2, 17; PDF p. 7; ADR-0004 / #69).
 *
 * Expense.project remains a V1-compatible string/code.
 * prisma/seed.ts copies this catalog into `Project` (`code`, `nameRo` as `name`, `active`).
 *
 * Retains all G0 demo codes (`ROSDC`, `MASTERCLASS`, `ROSPIN_ACADEMY`) alongside all 8 official
 * ROSPIN Google Form projects so existing G0 acceptance and security tests remain 100% green.
 */

export interface StaticDemoProject {
  readonly code: string;
  readonly nameRo: string;
  readonly nameEn: string;
  readonly active: boolean;
}

export const G0_DEMO_PROJECTS: readonly StaticDemoProject[] = [
  {
    code: 'ROSPIN_SAT_1',
    nameRo: 'ROSPIN-SAT-1',
    nameEn: 'ROSPIN-SAT-1',
    active: true,
  },
  {
    code: 'FAST_EXPO',
    nameRo: 'FAST Expo',
    nameEn: 'FAST Expo',
    active: true,
  },
  {
    code: 'ROSDC',
    nameRo: 'ROSDC — Romanian Space Design Competition (Demo)',
    nameEn: 'ROSDC — Romanian Space Design Competition (Demo)',
    active: true,
  },
  {
    code: 'ADMIN_HQ',
    nameRo: 'Admin/HQ',
    nameEn: 'Admin/HQ',
    active: true,
  },
  {
    code: 'RIVER_ROVER',
    nameRo: 'RIVER Rover',
    nameEn: 'RIVER Rover',
    active: true,
  },
  {
    code: 'ROSPIN_SCHOOL',
    nameRo: 'ROSPIN School',
    nameEn: 'ROSPIN School',
    active: true,
  },
  {
    code: 'FILIALA_CLUJ_NAPOCA',
    nameRo: 'Filiala Cluj-Napoca',
    nameEn: 'Cluj-Napoca Branch',
    active: true,
  },
  {
    code: 'OTHER',
    nameRo: 'Altele (Other)',
    nameEn: 'Other',
    active: true,
  },
  // Retained G0 demo codes for strict backward compatibility with G0 QA suites
  {
    code: 'MASTERCLASS',
    nameRo: 'Masterclass Educație Spațială (Demo)',
    nameEn: 'Space Education Masterclass (Demo)',
    active: true,
  },
  {
    code: 'ROSPIN_ACADEMY',
    nameRo: 'ROSPIN Academy (Demo)',
    nameEn: 'ROSPIN Academy (Demo)',
    active: true,
  },
] as const;

export type G0DemoProjectCode = (typeof G0_DEMO_PROJECTS)[number]['code'];

const ACTIVE_PROJECT_CODES = new Set(G0_DEMO_PROJECTS.filter((p) => p.active).map((p) => p.code));

export function isValidG0ProjectCode(code: string): boolean {
  return ACTIVE_PROJECT_CODES.has(code);
}

export function getG0DemoProjects(): readonly StaticDemoProject[] {
  return G0_DEMO_PROJECTS;
}
