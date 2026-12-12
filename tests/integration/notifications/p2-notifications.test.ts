import { randomUUID } from 'node:crypto';
import {
  AdvanceStatus,
  Branch,
  ExpenseStatus,
  NotificationType,
  PrismaClient,
  Role,
} from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getOutstandingAdvances } from '@/app/api/advances/outstanding/route';
import { POST as postNotificationRead } from '@/app/api/notifications/[id]/read/route';
import { GET as getNotifications } from '@/app/api/notifications/route';
import { POST as postScanDeadlines } from '@/app/api/notifications/scan-deadlines/route';
import { scanAdvanceDeadlines } from '@/modules/notifications/advance-deadline-scanner.service';
import {
  recordAdvanceTransitionNotifications,
  recordBudgetThresholdNotifications,
} from '@/modules/notifications/p2-notification-hook';
import { ERROR_CODES } from '@/shared/contracts/errors';
import { addCalendarDaysIso } from '@/shared/contracts/p2-contracts';
import { getCurrentBucharestIsoDate, type OutstandingAdvanceDto } from '@/shared/dto/advance-dto';
import { SEED_IDS, runSeed } from '../../../prisma/seed';
import { loginAs } from '../expenses/helpers';

type TestSession = Awaited<ReturnType<typeof loginAs>>;

vi.setConfig({ testTimeout: 60_000 });

const describePg = process.env.DATABASE_URL?.trim() ? describe : describe.skip;
const BASE_URL = 'http://localhost:3000';
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

interface InboxResponse {
  notifications: Array<{
    id: string;
    type: NotificationType;
    entity: string;
    entityId: string;
    createdAt: string;
    readAt: string | null;
  }>;
  total: number;
  page: number;
  pageSize: number;
}

interface OutstandingResponse {
  advances: OutstandingAdvanceDto[];
  total: number;
  overdueCount: number;
  page: number;
  pageSize: number;
}

const errorCode = async (response: Response) =>
  ((await response.json()) as { error: { code: string } }).error.code;

const getReq = (path: string, session?: TestSession) =>
  new Request(`${BASE_URL}${path}`, session ? { headers: { cookie: session.cookie } } : {});

const postMarkRead = (id: string, session: TestSession) =>
  postNotificationRead(
    new Request(`${BASE_URL}/api/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      headers: session.jsonHeaders(true),
    }),
    { params: Promise.resolve({ id }) }
  );

describePg(
  'P2-11 Notifications, Multi-Entity Live Visibility & Outstanding Register (#101)',
  () => {
    const db = new PrismaClient();
    const run = `p2-n11-${randomUUID().slice(0, 8)}`;
    let seq = 0;
    const nextId = (kind: string) => `${run}-${kind}-${++seq}`;

    const createdUserIds: string[] = [];
    const createdProjectIds: string[] = [];
    const createdBudgetIds: string[] = [];
    const createdAdvanceIds: string[] = [];
    const createdExpenseIds: string[] = [];

    beforeAll(async () => {
      await runSeed(db);
    });

    beforeEach(() => {
      vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');
      vi.stubEnv('ADVANCES_ENABLED', 'true');
      vi.stubEnv('PROJECT_BUDGETS_ENABLED', 'true');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    afterAll(async () => {
      try {
        const entityIds = [...createdAdvanceIds, ...createdExpenseIds, ...createdBudgetIds];
        if (entityIds.length > 0) {
          await db.notification.deleteMany({
            where: {
              OR: [
                { entityId: { in: entityIds } },
                ...(createdUserIds.length > 0 ? [{ recipientId: { in: createdUserIds } }] : []),
              ],
            },
          });
        }
        if (createdAdvanceIds.length > 0) {
          await db.advanceDeadlineExtension.deleteMany({
            where: { advanceId: { in: createdAdvanceIds } },
          });
          await db.advanceSettlement.deleteMany({
            where: { advanceId: { in: createdAdvanceIds } },
          });
          await db.advance.deleteMany({ where: { id: { in: createdAdvanceIds } } });
        }
        if (createdExpenseIds.length > 0) {
          await db.expense.deleteMany({ where: { id: { in: createdExpenseIds } } });
        }
        if (createdBudgetIds.length > 0) {
          await db.projectBudget.deleteMany({ where: { id: { in: createdBudgetIds } } });
        }
        if (createdProjectIds.length > 0) {
          await db.project.deleteMany({ where: { id: { in: createdProjectIds } } });
        }
        if (createdUserIds.length > 0) {
          await db.user.deleteMany({ where: { id: { in: createdUserIds } } });
        }
      } finally {
        await db.$disconnect();
      }
    });

    async function createTestUser(
      label: string,
      roles: Array<{ role: Role; branch: Branch | null }>
    ): Promise<string> {
      const id = nextId(`user-${label}`);
      createdUserIds.push(id);
      await db.user.create({
        data: {
          id,
          email: `${id}@example.com`,
          name: `Test ${label}`,
          roles: { create: roles },
        },
      });
      return id;
    }

    async function createIssuedAdvance(params: {
      authorId: string;
      branch: Branch;
      project?: string;
      requestedMinor?: number;
      issuedTransactionDateIso?: string;
      settlementDueDateIso: string;
      purpose?: string;
      status?: AdvanceStatus;
    }): Promise<string> {
      const id = nextId('adv');
      createdAdvanceIds.push(id);
      const amount = params.requestedMinor ?? 50_000;
      const status = params.status ?? AdvanceStatus.ISSUED;
      const isIssuedOrSettled = status === AdvanceStatus.ISSUED || status === AdvanceStatus.SETTLED;

      await db.advance.create({
        data: {
          id,
          authorId: params.authorId,
          project: params.project ?? 'ROSDC',
          branch: params.branch,
          requestedMinor: amount,
          issuedMinor: isIssuedOrSettled ? amount : null,
          issuedAt: isIssuedOrSettled ? new Date() : null,
          issuedTransactionDate: isIssuedOrSettled
            ? day(params.issuedTransactionDateIso ?? '2026-11-15')
            : null,
          issuedReference: isIssuedOrSettled ? `OP-${id}` : null,
          issuedById: isIssuedOrSettled ? SEED_IDS.users.financiarGlobal : null,
          approvedById:
            status !== AdvanceStatus.DRAFT && status !== AdvanceStatus.SUBMITTED
              ? SEED_IDS.users.coordinatorCluj
              : null,
          settlementDueDate: isIssuedOrSettled ? day(params.settlementDueDateIso) : null,
          settledAt: status === AdvanceStatus.SETTLED ? new Date() : null,
          status,
          purpose: params.purpose ?? `Avans P2 test ${id}`,
        },
      });
      return id;
    }

    it('enforces multi-entity live visibility on Expense, Advance & ProjectBudget including NOT-01 role revocation', async () => {
      const tempCoordId = await createTestUser('coord-cj', [
        { role: Role.COORDONATOR_FILIALA, branch: Branch.CLUJ_NAPOCA },
      ]);
      const tempAdminId = await createTestUser('admin-cj', [
        { role: Role.ADMIN, branch: Branch.CLUJ_NAPOCA },
      ]);
      const volunteerId = SEED_IDS.users.voluntarCluj;

      // 1. Create Expense, Advance, and Project + ProjectBudget in CLUJ_NAPOCA
      const expenseId = nextId('exp');
      createdExpenseIds.push(expenseId);
      await db.expense.create({
        data: {
          id: expenseId,
          authorId: volunteerId,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.SUBMITTED,
          totalMinor: 12_000,
        },
      });

      const advanceId = await createIssuedAdvance({
        authorId: volunteerId,
        branch: Branch.CLUJ_NAPOCA,
        settlementDueDateIso: '2026-12-30',
      });

      const projectId = nextId('proj');
      createdProjectIds.push(projectId);
      await db.project.create({
        data: { id: projectId, code: projectId, name: 'Proiect Notif Test' },
      });

      const budgetId = nextId('bud');
      createdBudgetIds.push(budgetId);
      await db.projectBudget.create({
        data: {
          id: budgetId,
          projectId,
          branch: Branch.CLUJ_NAPOCA,
          periodStart: day('2026-01-01'),
          periodEnd: day('2026-12-31'),
          limitMinor: 100_000,
        },
      });

      // 2. Verify helpers respect NOTIFICATIONS_ENABLED=false
      vi.stubEnv('NOTIFICATIONS_ENABLED', 'false');
      await db.$transaction(async (tx) => {
        const advCount = await recordAdvanceTransitionNotifications(tx, {
          advanceId,
          branch: Branch.CLUJ_NAPOCA,
          authorId: volunteerId,
          version: 1,
          toStatus: AdvanceStatus.SUBMITTED,
        });
        const budCount = await recordBudgetThresholdNotifications(tx, {
          budgetId,
          branch: Branch.CLUJ_NAPOCA,
          entryId: nextId('ent'),
          crossedThresholds: [80],
          availableMinor: 15_000,
        });
        expect(advCount).toBe(0);
        expect(budCount).toBe(0);
      });
      vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');

      // 3. Emit transactional Advance & Budget notifications + Expense notification
      const thresholdEntryId = nextId('ent');
      const overspendEntryId = nextId('ent');
      await db.$transaction(async (tx) => {
        await recordAdvanceTransitionNotifications(tx, {
          advanceId,
          branch: Branch.CLUJ_NAPOCA,
          authorId: volunteerId,
          version: 2,
          toStatus: AdvanceStatus.SUBMITTED,
          actorId: volunteerId,
        });
        // Idempotent duplicate call inside same/another tx must create 0 extra rows
        const dupAdv = await recordAdvanceTransitionNotifications(tx, {
          advanceId,
          branch: Branch.CLUJ_NAPOCA,
          authorId: volunteerId,
          version: 2,
          toStatus: AdvanceStatus.SUBMITTED,
          actorId: volunteerId,
        });
        expect(dupAdv).toBe(0);

        await recordAdvanceTransitionNotifications(tx, {
          advanceId,
          branch: Branch.CLUJ_NAPOCA,
          authorId: volunteerId,
          version: 3,
          toStatus: AdvanceStatus.APPROVED,
          actorId: tempCoordId,
        });

        await recordBudgetThresholdNotifications(tx, {
          budgetId,
          branch: Branch.CLUJ_NAPOCA,
          entryId: thresholdEntryId,
          crossedThresholds: [80, 90],
          availableMinor: 5_000,
        });
        const dupBud = await recordBudgetThresholdNotifications(tx, {
          budgetId,
          branch: Branch.CLUJ_NAPOCA,
          entryId: thresholdEntryId,
          crossedThresholds: [80, 90],
          availableMinor: 5_000,
        });
        expect(dupBud).toBe(0);

        await recordBudgetThresholdNotifications(tx, {
          budgetId,
          branch: Branch.CLUJ_NAPOCA,
          entryId: overspendEntryId,
          crossedThresholds: [80, 90, 100],
          availableMinor: -2_500,
        });
      });

      const expNotif = await db.notification.create({
        data: {
          recipientId: tempCoordId,
          type: NotificationType.EXPENSE_SUBMITTED,
          entity: 'Expense',
          entityId: expenseId,
          eventKey: `${run}:exp:${expenseId}`,
        },
      });

      // Direct DB rows for ADMIN (Advance + ProjectBudget) and VOLUNTAR (ProjectBudget — MUST stay invisible!)
      const adminAdvNotif = await db.notification.create({
        data: {
          recipientId: tempAdminId,
          type: NotificationType.ADVANCE_ISSUED,
          entity: 'Advance',
          entityId: advanceId,
          eventKey: `${run}:admin-adv:${advanceId}`,
        },
      });
      const adminBudNotif = await db.notification.create({
        data: {
          recipientId: tempAdminId,
          type: NotificationType.BUDGET_THRESHOLD_WARNING,
          entity: 'ProjectBudget',
          entityId: budgetId,
          eventKey: `${run}:admin-bud:${budgetId}`,
        },
      });
      const forbiddenVolBudNotif = await db.notification.create({
        data: {
          recipientId: volunteerId,
          type: NotificationType.BUDGET_OVERSPEND_ALERT,
          entity: 'ProjectBudget',
          entityId: budgetId,
          eventKey: `${run}:vol-bud:${budgetId}`,
        },
      });

      const coordSession = await loginAs(tempCoordId);
      const adminSession = await loginAs(tempAdminId);
      const volunteerSession = await loginAs(volunteerId);
      const bucCoordSession = await loginAs(SEED_IDS.users.coordinatorBucuresti);

      // Temp coordinator sees Expense, Advance (SUBMITTED), and ProjectBudget (WARNING + OVERSPEND) notifications
      const coordInboxRes = await getNotifications(
        getReq('/api/notifications?pageSize=100', coordSession)
      );
      expect(coordInboxRes.status).toBe(200);
      const coordInbox = (await coordInboxRes.json()) as InboxResponse;
      const coordEntityIds = coordInbox.notifications.map((n) => `${n.entity}:${n.type}`);
      expect(coordEntityIds).toEqual(
        expect.arrayContaining([
          'Expense:EXPENSE_SUBMITTED',
          'Advance:ADVANCE_SUBMITTED',
          'ProjectBudget:BUDGET_THRESHOLD_WARNING',
          'ProjectBudget:BUDGET_OVERSPEND_ALERT',
        ])
      );

      const coordAdvNotif = coordInbox.notifications.find(
        (n) => n.entity === 'Advance' && n.entityId === advanceId
      )!;
      const coordBudNotif = coordInbox.notifications.find(
        (n) =>
          n.entity === 'ProjectBudget' &&
          n.entityId === budgetId &&
          n.type === NotificationType.BUDGET_OVERSPEND_ALERT
      )!;

      // Non-recipient (București coordinator) gets 404 on markNotificationRead
      expect((await postMarkRead(coordAdvNotif.id, bucCoordSession)).status).toBe(404);
      expect((await postMarkRead(coordBudNotif.id, bucCoordSession)).status).toBe(404);

      // Volunteer sees own Advance APPROVED notification, NEVER sees ProjectBudget notification (even as recipient!)
      const volInboxRes = await getNotifications(
        getReq('/api/notifications?pageSize=100', volunteerSession)
      );
      expect(volInboxRes.status).toBe(200);
      const volInbox = (await volInboxRes.json()) as InboxResponse;
      expect(
        volInbox.notifications.some(
          (n) =>
            n.entity === 'Advance' &&
            n.entityId === advanceId &&
            n.type === NotificationType.ADVANCE_APPROVED
        )
      ).toBe(true);
      expect(volInbox.notifications.some((n) => n.entity === 'ProjectBudget')).toBe(false);
      const volBudReadRes = await postMarkRead(forbiddenVolBudNotif.id, volunteerSession);
      expect(volBudReadRes.status).toBe(404);
      expect(await errorCode(volBudReadRes)).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
      expect(
        (await db.notification.findUniqueOrThrow({ where: { id: forbiddenVolBudNotif.id } })).readAt
      ).toBeNull();

      // ADMIN sees both Advance & ProjectBudget notifications in scope
      const adminInboxRes = await getNotifications(
        getReq('/api/notifications?pageSize=100', adminSession)
      );
      expect(adminInboxRes.status).toBe(200);
      const adminInbox = (await adminInboxRes.json()) as InboxResponse;
      expect(adminInbox.notifications.map((n) => n.id)).toEqual(
        expect.arrayContaining([adminAdvNotif.id, adminBudNotif.id])
      );

      // Mark Advance notification read idempotently for coordinator
      const firstRead = await postMarkRead(coordAdvNotif.id, coordSession);
      expect(firstRead.status).toBe(200);
      const firstReadBody = (await firstRead.json()) as { notification: { readAt: string } };
      expect(firstReadBody.notification.readAt).toBeTruthy();

      // NOT-01 Live role revocation: revoke temp coordinator's grant -> ALL entities disappear immediately!
      await db.userRole.deleteMany({ where: { userId: tempCoordId } });

      const revokedInboxRes = await getNotifications(
        getReq('/api/notifications?pageSize=100', coordSession)
      );
      expect(revokedInboxRes.status).toBe(200);
      const revokedInbox = (await revokedInboxRes.json()) as InboxResponse;
      expect(revokedInbox.notifications).toEqual([]);
      expect(revokedInbox.total).toBe(0);

      for (const notifId of [expNotif.id, coordAdvNotif.id, coordBudNotif.id]) {
        const readRes = await postMarkRead(notifId, coordSession);
        expect(readRes.status).toBe(404);
        expect(await errorCode(readRes)).toBe(ERROR_CODES.RESOURCE_NOT_FOUND);
      }
      expect(
        (await db.notification.findUniqueOrThrow({ where: { id: coordBudNotif.id } })).readAt
      ).toBeNull();

      // Revoke ADMIN role -> Advance & Budget notifications disappear immediately too!
      await db.userRole.deleteMany({ where: { userId: tempAdminId } });
      const revokedAdminInbox = (await (
        await getNotifications(getReq('/api/notifications?pageSize=100', adminSession))
      ).json()) as InboxResponse;
      expect(revokedAdminInbox.notifications).toEqual([]);
      expect((await postMarkRead(adminAdvNotif.id, adminSession)).status).toBe(404);
      expect((await postMarkRead(adminBudNotif.id, adminSession)).status).toBe(404);
    });

    it('runs 5x concurrent deadline scans with zero duplicates and re-arms cleanly after deadline extension', async () => {
      const refDate = '2026-12-13';
      const authorId = SEED_IDS.users.voluntarCluj;

      // Create 4 ISSUED advances in CLUJ_NAPOCA covering upcoming-7d, upcoming-3d, due-today, and overdue,
      // plus 1 SETTLED advance that must be ignored.
      const advUpcoming7 = await createIssuedAdvance({
        authorId,
        branch: Branch.CLUJ_NAPOCA,
        settlementDueDateIso: '2026-12-20', // +7d -> upcoming:7 (author)
      });
      const advUpcoming2 = await createIssuedAdvance({
        authorId,
        branch: Branch.CLUJ_NAPOCA,
        settlementDueDateIso: '2026-12-15', // +2d -> upcoming:7 + upcoming:3 (author)
      });
      const advDueToday = await createIssuedAdvance({
        authorId,
        branch: Branch.CLUJ_NAPOCA,
        settlementDueDateIso: '2026-12-13', // 0d -> due (author + Cluj/global FINANCIAR)
      });
      const advOverdue = await createIssuedAdvance({
        authorId,
        branch: Branch.CLUJ_NAPOCA,
        settlementDueDateIso: '2026-12-10', // -3d -> overdue (author + Cluj/global COORD + FINANCIAR)
      });
      const advSettled = await createIssuedAdvance({
        authorId,
        branch: Branch.CLUJ_NAPOCA,
        settlementDueDateIso: '2026-12-01',
        status: AdvanceStatus.SETTLED,
      });

      // 5x concurrent scans on CLUJ_NAPOCA
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          scanAdvanceDeadlines({
            branches: [Branch.CLUJ_NAPOCA],
            referenceDateIso: refDate,
          })
        )
      );

      const ourAdvances = [advUpcoming7, advUpcoming2, advDueToday, advOverdue, advSettled];
      const stored = await db.notification.findMany({
        where: { entity: 'Advance', entityId: { in: ourAdvances } },
      });

      // Zero notifications for SETTLED advance
      expect(stored.filter((n) => n.entityId === advSettled)).toHaveLength(0);

      // Upcoming 7d -> author only, 1 notification
      const up7Rows = stored.filter((n) => n.entityId === advUpcoming7);
      expect(up7Rows).toHaveLength(1);
      expect(up7Rows[0]).toMatchObject({
        recipientId: authorId,
        type: NotificationType.ADVANCE_DEADLINE_UPCOMING,
        eventKey: `advance:${advUpcoming7}:deadline:upcoming:7:2026-12-20`,
      });

      // Upcoming 2d -> author only, 2 distinct milestone notifications (7d and 3d)
      const up2Rows = stored.filter((n) => n.entityId === advUpcoming2);
      expect(up2Rows).toHaveLength(2);
      expect(up2Rows.map((r) => r.eventKey).sort()).toEqual([
        `advance:${advUpcoming2}:deadline:upcoming:3:2026-12-15`,
        `advance:${advUpcoming2}:deadline:upcoming:7:2026-12-15`,
      ]);

      // Due today -> author + Cluj FINANCIAR + Global FINANCIAR (NOT București coordinator, NOT Cluj coordinator)
      const dueRecipients = stored
        .filter(
          (n) => n.entityId === advDueToday && n.type === NotificationType.ADVANCE_DEADLINE_DUE
        )
        .map((n) => n.recipientId);
      expect(dueRecipients).toContain(authorId);
      expect(dueRecipients).toContain(SEED_IDS.users.financiarCluj);
      expect(dueRecipients).toContain(SEED_IDS.users.financiarGlobal);
      expect(dueRecipients).not.toContain(SEED_IDS.users.coordinatorCluj);
      expect(dueRecipients).not.toContain(SEED_IDS.users.coordinatorBucuresti);
      expect(new Set(dueRecipients).size).toBe(dueRecipients.length);

      // Overdue -> author + Cluj COORD + Cluj FINANCIAR + Global FINANCIAR (NOT București coordinator)
      const overdueRecipients = stored
        .filter((n) => n.entityId === advOverdue && n.type === NotificationType.ADVANCE_OVERDUE)
        .map((n) => n.recipientId);
      expect(overdueRecipients).toContain(authorId);
      expect(overdueRecipients).toContain(SEED_IDS.users.coordinatorCluj);
      expect(overdueRecipients).toContain(SEED_IDS.users.financiarCluj);
      expect(overdueRecipients).toContain(SEED_IDS.users.financiarGlobal);
      expect(overdueRecipients).not.toContain(SEED_IDS.users.coordinatorBucuresti);
      expect(new Set(overdueRecipients).size).toBe(overdueRecipients.length);

      // Verify zero duplicates across 5 concurrent runs (unique pair count == row count)
      const uniquePairs = new Set(stored.map((n) => `${n.recipientId}::${n.eventKey}`));
      expect(uniquePairs.size).toBe(stored.length);

      // Repeat scan on same date creates 0 new notifications
      const repeat = await scanAdvanceDeadlines({
        branches: [Branch.CLUJ_NAPOCA],
        referenceDateIso: refDate,
      });
      expect(repeat.createdCount).toBe(0);
      expect(results.reduce((sum, r) => sum + r.createdCount, 0)).toBeGreaterThanOrEqual(
        stored.length
      );

      // Deadline extension re-arming: extend advUpcoming7 from 2026-12-20 to 2027-01-10
      await db.$transaction([
        db.advanceDeadlineExtension.create({
          data: {
            advanceId: advUpcoming7,
            previousDueDate: day('2026-12-20'),
            newDueDate: day('2027-01-10'),
            reason: 'Prelungire proiect',
            actorId: SEED_IDS.users.financiarCluj,
          },
        }),
        db.advance.update({
          where: { id: advUpcoming7 },
          data: { settlementDueDate: day('2027-01-10'), version: { increment: 1 } },
        }),
      ]);

      // Scanning 7 days before new due date re-arms upcoming:7 with new date
      await scanAdvanceDeadlines({
        branches: [Branch.CLUJ_NAPOCA],
        referenceDateIso: '2027-01-03',
      });
      const rearmedUpcoming = await db.notification.findMany({
        where: {
          entityId: advUpcoming7,
          recipientId: authorId,
          type: NotificationType.ADVANCE_DEADLINE_UPCOMING,
        },
      });
      expect(rearmedUpcoming.map((r) => r.eventKey).sort()).toEqual([
        `advance:${advUpcoming7}:deadline:upcoming:7:2026-12-20`,
        `advance:${advUpcoming7}:deadline:upcoming:7:2027-01-10`,
      ]);

      // Scanning past new due date creates ADVANCE_OVERDUE with the extended due date
      await scanAdvanceDeadlines({
        branches: [Branch.CLUJ_NAPOCA],
        referenceDateIso: '2027-01-11',
      });
      const rearmedOverdue = await db.notification.findFirst({
        where: {
          entityId: advUpcoming7,
          recipientId: SEED_IDS.users.coordinatorCluj,
          eventKey: `advance:${advUpcoming7}:deadline:overdue:2027-01-10`,
        },
      });
      expect(rearmedOverdue).not.toBeNull();
    });

    it('enforces RBAC, branch isolation, filters & pagination on GET /api/advances/outstanding', async () => {
      const todayIso = getCurrentBucharestIsoDate();
      const overdueIso = addCalendarDaysIso(todayIso, -4);
      const futureIso = addCalendarDaysIso(todayIso, 10);

      // Own overdue advance for voluntarCluj (with active linked expense)
      const clujVolOverdueId = await createIssuedAdvance({
        authorId: SEED_IDS.users.voluntarCluj,
        branch: Branch.CLUJ_NAPOCA,
        project: 'ROSDC',
        requestedMinor: 40_000,
        settlementDueDateIso: overdueIso,
      });
      const linkedExpenseId = nextId('exp-link');
      createdExpenseIds.push(linkedExpenseId);
      await db.expense.create({
        data: {
          id: linkedExpenseId,
          authorId: SEED_IDS.users.voluntarCluj,
          project: 'ROSDC',
          branch: Branch.CLUJ_NAPOCA,
          status: ExpenseStatus.DRAFT,
          totalMinor: 35_000,
        },
      });
      await db.advanceSettlement.create({
        data: { advanceId: clujVolOverdueId, expenseId: linkedExpenseId },
      });

      // Second Cluj advance authored by a different volunteer (voluntarMultiBranch), not overdue
      const clujOtherVolId = await createIssuedAdvance({
        authorId: SEED_IDS.users.voluntarMultiBranch,
        branch: Branch.CLUJ_NAPOCA,
        project: 'MASTERCLASS',
        requestedMinor: 25_000,
        settlementDueDateIso: futureIso,
      });

      // București overdue advance authored by voluntarGlobal
      const bucOverdueId = await createIssuedAdvance({
        authorId: SEED_IDS.users.voluntarGlobal,
        branch: Branch.BUCURESTI,
        project: 'ROSDC',
        requestedMinor: 60_000,
        settlementDueDateIso: overdueIso,
      });

      // Settled advance in Cluj must NEVER appear in outstanding register
      const settledClujId = await createIssuedAdvance({
        authorId: SEED_IDS.users.voluntarCluj,
        branch: Branch.CLUJ_NAPOCA,
        settlementDueDateIso: overdueIso,
        status: AdvanceStatus.SETTLED,
      });

      // 1. Unauthenticated -> 401
      const unauthRes = await getOutstandingAdvances(getReq('/api/advances/outstanding'));
      expect(unauthRes.status).toBe(401);
      expect(await errorCode(unauthRes)).toBe(ERROR_CODES.UNAUTHENTICATED);

      const volCluj = await loginAs(SEED_IDS.users.voluntarCluj);
      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const finCluj = await loginAs(SEED_IDS.users.financiarCluj);
      const admin = await loginAs(SEED_IDS.users.admin);

      // 2. Feature flag disabled -> 403 FEATURE_DISABLED
      vi.stubEnv('ADVANCES_ENABLED', 'false');
      const disabledRes = await getOutstandingAdvances(
        getReq('/api/advances/outstanding', volCluj)
      );
      expect(disabledRes.status).toBe(403);
      expect(await errorCode(disabledRes)).toBe(ERROR_CODES.FEATURE_DISABLED);
      vi.stubEnv('ADVANCES_ENABLED', 'true');

      // 3. Invalid query -> 400 INVALID_QUERY
      const badQueryRes = await getOutstandingAdvances(
        getReq('/api/advances/outstanding?overdueOnly=maybe', finCluj)
      );
      expect(badQueryRes.status).toBe(400);
      expect(await errorCode(badQueryRes)).toBe(ERROR_CODES.INVALID_QUERY);

      // 4. VOLUNTAR sees ONLY own ISSUED advances; out-of-scope ?branch=BUCURESTI -> 403 BRANCH_NOT_ALLOWED
      const volRes = await getOutstandingAdvances(
        getReq('/api/advances/outstanding?pageSize=100', volCluj)
      );
      expect(volRes.status).toBe(200);
      expect(volRes.headers.get('cache-control')).toContain('no-store');
      const volBody = (await volRes.json()) as OutstandingResponse;
      const volIds = volBody.advances.map((a) => a.id);
      expect(volIds).toContain(clujVolOverdueId);
      expect(volIds).not.toContain(clujOtherVolId);
      expect(volIds).not.toContain(bucOverdueId);
      expect(volIds).not.toContain(settledClujId);

      const ownItem = volBody.advances.find((a) => a.id === clujVolOverdueId)!;
      expect(ownItem).toMatchObject({
        id: clujVolOverdueId,
        issuedMinor: 40_000,
        settlementDueDate: overdueIso,
        isOverdue: true,
        daysUntilDue: 0,
        daysOverdue: 4,
        linkedExpenseId,
        linkedExpenseStatus: ExpenseStatus.DRAFT,
      });

      const volCrossBranch = await getOutstandingAdvances(
        getReq('/api/advances/outstanding?branch=BUCURESTI', volCluj)
      );
      expect(volCrossBranch.status).toBe(403);
      expect(await errorCode(volCrossBranch)).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);

      // 5. Branch staff (COORDONATOR_FILIALA / FINANCIAR Cluj) see Cluj advances only; ?branch=BUCURESTI -> 403
      for (const staffSession of [coordCluj, finCluj]) {
        const staffRes = await getOutstandingAdvances(
          getReq('/api/advances/outstanding?pageSize=100', staffSession)
        );
        expect(staffRes.status).toBe(200);
        const staffBody = (await staffRes.json()) as OutstandingResponse;
        const staffIds = staffBody.advances.map((a) => a.id);
        expect(staffIds).toContain(clujVolOverdueId);
        expect(staffIds).toContain(clujOtherVolId);
        expect(staffIds).not.toContain(bucOverdueId);
        expect(staffIds).not.toContain(settledClujId);

        const staffCross = await getOutstandingAdvances(
          getReq('/api/advances/outstanding?branch=BUCURESTI', staffSession)
        );
        expect(staffCross.status).toBe(403);
        expect(await errorCode(staffCross)).toBe(ERROR_CODES.BRANCH_NOT_ALLOWED);
      }

      // 6. overdueOnly=true + project filter + pagination for ADMIN (global oversight)
      const overdueRes = await getOutstandingAdvances(
        getReq('/api/advances/outstanding?branch=CLUJ_NAPOCA&overdueOnly=true&pageSize=100', admin)
      );
      expect(overdueRes.status).toBe(200);
      const overdueBody = (await overdueRes.json()) as OutstandingResponse;
      expect(overdueBody.advances.map((a) => a.id)).toContain(clujVolOverdueId);
      expect(overdueBody.advances.map((a) => a.id)).not.toContain(clujOtherVolId);
      expect(overdueBody.advances.every((a) => a.isOverdue)).toBe(true);

      const projectRes = await getOutstandingAdvances(
        getReq(
          '/api/advances/outstanding?branch=CLUJ_NAPOCA&project=MASTERCLASS&page=1&pageSize=1',
          admin
        )
      );
      expect(projectRes.status).toBe(200);
      const projectBody = (await projectRes.json()) as OutstandingResponse;
      expect(projectBody.page).toBe(1);
      expect(projectBody.pageSize).toBe(1);
      expect(projectBody.advances).toHaveLength(1);
      expect(projectBody.advances[0]!.project).toBe('MASTERCLASS');

      const bucRes = await getOutstandingAdvances(
        getReq('/api/advances/outstanding?branch=BUCURESTI&pageSize=100', admin)
      );
      expect(bucRes.status).toBe(200);
      const bucBody = (await bucRes.json()) as OutstandingResponse;
      expect(bucBody.advances.map((a) => a.id)).toContain(bucOverdueId);
    });

    it('enforces CSRF, feature flags, RBAC & branch scoping on POST /api/notifications/scan-deadlines', async () => {
      const todayIso = getCurrentBucharestIsoDate();
      const overdueIso = addCalendarDaysIso(todayIso, -2);

      const clujOverdueId = await createIssuedAdvance({
        authorId: SEED_IDS.users.voluntarCluj,
        branch: Branch.CLUJ_NAPOCA,
        settlementDueDateIso: overdueIso,
      });
      const bucOverdueId = await createIssuedAdvance({
        authorId: SEED_IDS.users.voluntarGlobal,
        branch: Branch.BUCURESTI,
        settlementDueDateIso: overdueIso,
      });

      // 1. Unauthenticated -> 401
      const unauthRes = await postScanDeadlines(
        new Request(`${BASE_URL}/api/notifications/scan-deadlines`, { method: 'POST' })
      );
      expect(unauthRes.status).toBe(401);
      expect(await errorCode(unauthRes)).toBe(ERROR_CODES.UNAUTHENTICATED);

      const coordCluj = await loginAs(SEED_IDS.users.coordinatorCluj);
      const finGlobal = await loginAs(SEED_IDS.users.financiarGlobal);

      // 2. Missing CSRF -> 403 CSRF_INVALID; wrong Origin -> 403 CSRF_ORIGIN_INVALID
      const noCsrf = await postScanDeadlines(
        new Request(`${BASE_URL}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(false),
        })
      );
      expect(noCsrf.status).toBe(403);
      expect(await errorCode(noCsrf)).toBe(ERROR_CODES.CSRF_INVALID);

      const badOrigin = await postScanDeadlines(
        new Request(`${BASE_URL}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: { ...coordCluj.jsonHeaders(true), origin: 'https://evil.example' },
        })
      );
      expect(badOrigin.status).toBe(403);
      expect(await errorCode(badOrigin)).toBe(ERROR_CODES.CSRF_ORIGIN_INVALID);

      // 3. Feature flags: BOTH ADVANCES_ENABLED and NOTIFICATIONS_ENABLED are required
      vi.stubEnv('ADVANCES_ENABLED', 'false');
      const noAdvancesFlag = await postScanDeadlines(
        new Request(`${BASE_URL}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(true),
        })
      );
      expect(noAdvancesFlag.status).toBe(403);
      expect(await errorCode(noAdvancesFlag)).toBe(ERROR_CODES.FEATURE_DISABLED);

      vi.stubEnv('ADVANCES_ENABLED', 'true');
      vi.stubEnv('NOTIFICATIONS_ENABLED', 'false');
      const noNotifFlag = await postScanDeadlines(
        new Request(`${BASE_URL}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(true),
        })
      );
      expect(noNotifFlag.status).toBe(403);
      expect(await errorCode(noNotifFlag)).toBe(ERROR_CODES.FEATURE_DISABLED);
      vi.stubEnv('NOTIFICATIONS_ENABLED', 'true');

      // 4. VOLUNTAR, ADMIN, PARTICIPANT -> 403 FORBIDDEN
      for (const userId of [
        SEED_IDS.users.voluntarCluj,
        SEED_IDS.users.admin,
        SEED_IDS.users.participant,
      ]) {
        const session = await loginAs(userId);
        const res = await postScanDeadlines(
          new Request(`${BASE_URL}/api/notifications/scan-deadlines`, {
            method: 'POST',
            headers: session.jsonHeaders(true),
          })
        );
        expect(res.status, userId).toBe(403);
        expect(await errorCode(res), userId).toBe(ERROR_CODES.FORBIDDEN);
      }

      // 5. Cluj coordinator scans ONLY CLUJ_NAPOCA advances (București advance remains untouched!)
      const firstClujScan = await postScanDeadlines(
        new Request(`${BASE_URL}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(true),
        })
      );
      expect(firstClujScan.status).toBe(200);
      expect(firstClujScan.headers.get('cache-control')).toContain('no-store');
      const firstBody = (await firstClujScan.json()) as {
        scannedCount: number;
        createdCount: number;
      };
      expect(Object.keys(firstBody).sort()).toEqual(['createdCount', 'scannedCount']);
      expect(firstBody.scannedCount).toBeGreaterThanOrEqual(1);
      expect(firstBody.createdCount).toBeGreaterThanOrEqual(1);

      expect(
        await db.notification.count({ where: { entityId: clujOverdueId } })
      ).toBeGreaterThanOrEqual(3);
      expect(await db.notification.count({ where: { entityId: bucOverdueId } })).toBe(0);

      // Repeat scan by Cluj coordinator creates 0 duplicates
      const secondClujScan = await postScanDeadlines(
        new Request(`${BASE_URL}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: coordCluj.jsonHeaders(true),
        })
      );
      expect(secondClujScan.status).toBe(200);
      expect(((await secondClujScan.json()) as { createdCount: number }).createdCount).toBe(0);

      // 6. Global FINANCIAR scans all branches including BUCURESTI
      const globalScan = await postScanDeadlines(
        new Request(`${BASE_URL}/api/notifications/scan-deadlines`, {
          method: 'POST',
          headers: finGlobal.jsonHeaders(true),
        })
      );
      expect(globalScan.status).toBe(200);
      expect(
        await db.notification.count({ where: { entityId: bucOverdueId } })
      ).toBeGreaterThanOrEqual(3);
    });
  }
);
