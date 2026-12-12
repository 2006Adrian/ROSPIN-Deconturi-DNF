/**
 * Fictional demo user catalog matching `prisma/seed.ts` (`[PDF]` pp. 3–5, `E04`, `E15`).
 *
 * - Strictly fictional `@example.com` emails and demo names — zero real PII.
 * - Includes all 9 official ROSPIN roles, the 15-year-old minor with synthetic parental consent,
 *   the 17-year-old minor, the dual-role AC-3 volunteer+coordinator, and multi-branch/global volunteers.
 * - No Prisma imports; authenticates via `POST /api/session` (`{ seedUserId }`).
 */

import type { BranchCode, RoleCode, ViewerRoleGrantDto } from './types';

export type DemoUserGroup = 'volunteer' | 'coordinator' | 'finance' | 'other';

export interface DemoSeedUserCard {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly group: DemoUserGroup;
  readonly branch: BranchCode | null;
  readonly roles: readonly ViewerRoleGrantDto[];
  readonly minorAge?: 15 | 17;
  readonly syntheticParentalConsentRecorded?: boolean;
  readonly badgeKey?:
    | 'minor15Consent'
    | 'minor17'
    | 'ac3DualRole'
    | 'multiBranchE15'
    | 'globalVolunteerE15'
    | 'secondBranchCoord'
    | 'globalFinance'
    | 'branchFinance'
    | 'adminConservative';
}

export const DEMO_SEED_USERS: readonly DemoSeedUserCard[] = [
  {
    id: 'seed-user-voluntar-cluj',
    email: 'voluntar.cluj@example.com',
    name: 'Demo Voluntar Cluj',
    group: 'volunteer',
    branch: 'CLUJ_NAPOCA',
    roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
  },
  {
    id: 'seed-user-voluntar-multi',
    email: 'voluntar.multi@example.com',
    name: 'Demo Voluntar Multi-Filială (E15)',
    group: 'volunteer',
    branch: null,
    roles: [
      { role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' },
      { role: 'VOLUNTAR', branch: 'TIMISOARA' },
    ],
    badgeKey: 'multiBranchE15',
  },
  {
    id: 'seed-user-voluntar-global',
    email: 'voluntar.global@example.com',
    name: 'Demo Voluntar Global (E15)',
    group: 'volunteer',
    branch: null,
    roles: [{ role: 'VOLUNTAR', branch: null }],
    badgeKey: 'globalVolunteerE15',
  },
  {
    id: 'seed-user-minor-15',
    email: 'minor15.demo@example.com',
    name: 'Demo Elev Minor 15 ani (Acord Sintetic)',
    group: 'volunteer',
    branch: 'CLUJ_NAPOCA',
    roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
    minorAge: 15,
    syntheticParentalConsentRecorded: true,
    badgeKey: 'minor15Consent',
  },
  {
    id: 'seed-user-minor-17',
    email: 'minor17.demo@example.com',
    name: 'Demo Elev Minor 17 ani',
    group: 'volunteer',
    branch: 'CLUJ_NAPOCA',
    roles: [{ role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' }],
    minorAge: 17,
    syntheticParentalConsentRecorded: false,
    badgeKey: 'minor17',
  },
  {
    id: 'seed-user-dual-cluj',
    email: 'dual.coord.voluntar@example.com',
    name: 'Demo Coordonator-Voluntar Cluj (AC-3)',
    group: 'coordinator',
    branch: 'CLUJ_NAPOCA',
    roles: [
      { role: 'VOLUNTAR', branch: 'CLUJ_NAPOCA' },
      { role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' },
    ],
    badgeKey: 'ac3DualRole',
  },
  {
    id: 'seed-user-coord-cluj',
    email: 'coordonator.cluj@example.com',
    name: 'Demo Coordonator Cluj',
    group: 'coordinator',
    branch: 'CLUJ_NAPOCA',
    roles: [{ role: 'COORDONATOR_FILIALA', branch: 'CLUJ_NAPOCA' }],
  },
  {
    id: 'seed-user-coord-bucuresti',
    email: 'coordonator.bucuresti@example.com',
    name: 'Demo Coordonator București',
    group: 'coordinator',
    branch: 'BUCURESTI',
    roles: [{ role: 'COORDONATOR_FILIALA', branch: 'BUCURESTI' }],
    badgeKey: 'secondBranchCoord',
  },
  {
    id: 'seed-user-financiar-global',
    email: 'financiar.global@example.com',
    name: 'Demo Financiar Global',
    group: 'finance',
    branch: 'BUCURESTI',
    roles: [{ role: 'FINANCIAR', branch: null }],
    badgeKey: 'globalFinance',
  },
  {
    id: 'seed-user-financiar-cluj',
    email: 'financiar.cluj@example.com',
    name: 'Demo Financiar Cluj',
    group: 'finance',
    branch: 'CLUJ_NAPOCA',
    roles: [{ role: 'FINANCIAR', branch: 'CLUJ_NAPOCA' }],
    badgeKey: 'branchFinance',
  },
  {
    id: 'seed-user-admin',
    email: 'admin.demo@example.com',
    name: 'Demo Admin ROSPIN',
    group: 'other',
    branch: 'BUCURESTI',
    roles: [{ role: 'ADMIN', branch: null }],
    badgeKey: 'adminConservative',
  },
  {
    id: 'seed-user-resp-voluntari',
    email: 'responsabil.voluntari@example.com',
    name: 'Demo Responsabil Voluntari',
    group: 'other',
    branch: 'CLUJ_NAPOCA',
    roles: [{ role: 'RESPONSABIL_VOLUNTARI', branch: 'CLUJ_NAPOCA' }],
  },
  {
    id: 'seed-user-editor-curs',
    email: 'editor.curs@example.com',
    name: 'Demo Editor Curs',
    group: 'other',
    branch: 'TIMISOARA',
    roles: [{ role: 'EDITOR_CURS', branch: null }],
  },
  {
    id: 'seed-user-editor-stiri',
    email: 'editor.stiri@example.com',
    name: 'Demo Editor Știri',
    group: 'other',
    branch: 'PITESTI',
    roles: [{ role: 'EDITOR_STIRI', branch: null }],
  },
  {
    id: 'seed-user-staff-eveniment',
    email: 'staff.eveniment@example.com',
    name: 'Demo Staff Eveniment',
    group: 'other',
    branch: 'BUZAU',
    roles: [{ role: 'STAFF_EVENIMENT', branch: 'BUZAU' }],
  },
  {
    id: 'seed-user-participant',
    email: 'participant.demo@example.com',
    name: 'Demo Participant',
    group: 'other',
    branch: 'CLUJ_NAPOCA',
    roles: [{ role: 'PARTICIPANT', branch: 'CLUJ_NAPOCA' }],
  },
];

export const ALL_OFFICIAL_ROSPIN_ROLES: readonly RoleCode[] = [
  'ADMIN',
  'COORDONATOR_FILIALA',
  'RESPONSABIL_VOLUNTARI',
  'FINANCIAR',
  'EDITOR_CURS',
  'EDITOR_STIRI',
  'STAFF_EVENIMENT',
  'VOLUNTAR',
  'PARTICIPANT',
];
