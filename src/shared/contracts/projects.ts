/**
 * Static fictional G0 demo project catalog (V1 §§1, 3.2, 17; PDF p. 7).
 *
 * Expense.project remains a V1-compatible string/code in G0.
 * G0 does NOT require the persistent G1 Prisma `Project` model (added additively in #18 / G1-01).
 * prisma/seed.ts copies this catalog into `Project` (`code`, `nameRo` as `name`, `active`).
 */

export interface StaticDemoProject {
  readonly code: string;
  readonly nameRo: string;
  readonly nameEn: string;
  readonly active: boolean;
}

export const G0_DEMO_PROJECTS: readonly StaticDemoProject[] = [
  {
    code: 'ROSDC',
    nameRo: 'ROSDC — Romanian Space Design Competition (Demo)',
    nameEn: 'ROSDC — Romanian Space Design Competition (Demo)',
    active: true,
  },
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
