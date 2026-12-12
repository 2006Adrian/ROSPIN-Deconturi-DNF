import { AdvanceStatus, Branch, ExpenseStatus, NotificationType } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  buildAdvanceDeadlineEventKey,
  evaluateAdvanceDeadlineMilestones,
} from '@/modules/notifications/advance-deadline-scanner.service';
import {
  buildAdvanceTransitionEventKey,
  buildBudgetOverspendEventKey,
  buildBudgetThresholdEventKey,
} from '@/modules/notifications/p2-notification-hook';
import { addCalendarDaysIso, diffCalendarDaysIso } from '@/shared/contracts/p2-contracts';
import {
  computeAdvanceDueMetrics,
  getCurrentBucharestIsoDate,
  toOutstandingAdvanceDto,
} from '@/shared/dto/advance-dto';

describe('P2-11 Advance deadlines, calendar delta & notification key unit tests (#101)', () => {
  describe('Europe/Bucharest calendar date & day deltas', () => {
    it('resolves Europe/Bucharest calendar date across winter (UTC+2) and summer DST (UTC+3) boundaries', () => {
      // 2026-12-12 22:30 UTC is 2026-12-13 00:30 in Europe/Bucharest (EET, UTC+2)
      expect(getCurrentBucharestIsoDate(new Date('2026-12-12T22:30:00.000Z'))).toBe('2026-12-13');
      // 2026-12-12 21:59 UTC is still 2026-12-12 23:59 in Europe/Bucharest
      expect(getCurrentBucharestIsoDate(new Date('2026-12-12T21:59:59.000Z'))).toBe('2026-12-12');
      // 2026-06-15 21:30 UTC is 2026-06-16 00:30 in Europe/Bucharest (EEST, UTC+3)
      expect(getCurrentBucharestIsoDate(new Date('2026-06-15T21:30:00.000Z'))).toBe('2026-06-16');
    });

    it('computes exact calendar day additions and differences across month/year boundaries', () => {
      expect(addCalendarDaysIso('2026-12-13', 30)).toBe('2027-01-12');
      expect(diffCalendarDaysIso('2027-01-12', '2026-12-13')).toBe(30);
      expect(diffCalendarDaysIso('2026-12-13', '2026-12-13')).toBe(0);
      expect(diffCalendarDaysIso('2026-12-10', '2026-12-13')).toBe(-3);
    });
  });

  describe('isOverdue & due metrics derivation', () => {
    it('returns non-overdue null metrics for non-ISSUED advances or missing due dates', () => {
      for (const status of [
        AdvanceStatus.DRAFT,
        AdvanceStatus.SUBMITTED,
        AdvanceStatus.APPROVED,
        AdvanceStatus.REJECTED,
        AdvanceStatus.SETTLED,
      ]) {
        expect(computeAdvanceDueMetrics(status, '2026-12-01', '2026-12-13')).toEqual({
          isOverdue: false,
          daysUntilDue: null,
          daysOverdue: null,
        });
      }

      expect(computeAdvanceDueMetrics(AdvanceStatus.ISSUED, null, '2026-12-13')).toEqual({
        isOverdue: false,
        daysUntilDue: null,
        daysOverdue: null,
      });
    });

    it('derives upcoming, due-today, and overdue metrics deterministically for ISSUED advances', () => {
      expect(computeAdvanceDueMetrics(AdvanceStatus.ISSUED, '2026-12-20', '2026-12-13')).toEqual({
        isOverdue: false,
        daysUntilDue: 7,
        daysOverdue: 0,
      });

      expect(computeAdvanceDueMetrics(AdvanceStatus.ISSUED, '2026-12-13', '2026-12-13')).toEqual({
        isOverdue: false,
        daysUntilDue: 0,
        daysOverdue: 0,
      });

      expect(computeAdvanceDueMetrics(AdvanceStatus.ISSUED, '2026-12-12', '2026-12-13')).toEqual({
        isOverdue: true,
        daysUntilDue: 0,
        daysOverdue: 1,
      });

      expect(
        computeAdvanceDueMetrics(
          AdvanceStatus.ISSUED,
          new Date('2026-12-01T00:00:00.000Z'),
          '2026-12-13'
        )
      ).toEqual({
        isOverdue: true,
        daysUntilDue: 0,
        daysOverdue: 12,
      });
    });

    it('maps toOutstandingAdvanceDto with derived overdue metrics, linked expense, and E06 IBAN scrubbing', () => {
      const dto = toOutstandingAdvanceDto(
        {
          id: 'adv-1',
          authorId: 'user-1',
          author: { id: 'user-1', name: 'Voluntar Demo' },
          project: 'ROSDC',
          projectCatalog: { code: 'ROSDC', name: 'ROSDC' },
          branch: Branch.CLUJ_NAPOCA,
          issuedMinor: 50_000,
          issuedTransactionDate: new Date('2026-11-10T00:00:00.000Z'),
          settlementDueDate: new Date('2026-12-10T00:00:00.000Z'),
          purpose: 'Transfer in RO00TEST0000000000001234',
          linkedExpense: { id: 'exp-1', status: ExpenseStatus.DRAFT },
        },
        '2026-12-13'
      );

      expect(dto).toMatchObject({
        id: 'adv-1',
        issuedMinor: 50_000,
        issuedTransactionDate: '2026-11-10',
        settlementDueDate: '2026-12-10',
        isOverdue: true,
        daysUntilDue: 0,
        daysOverdue: 3,
        linkedExpenseId: 'exp-1',
        linkedExpenseStatus: ExpenseStatus.DRAFT,
        purpose: '•••',
      });
    });
  });

  describe('Milestone evaluation, event keys & deadline extension re-arming', () => {
    it('evaluates upcoming (7d & 3d window), due-today, and overdue milestones cleanly', () => {
      const advanceId = 'adv-101';
      const dueDate = '2026-12-20';
      const offsets = [7, 3];

      // 8 days before due -> no reminder yet
      expect(
        evaluateAdvanceDeadlineMilestones({
          advanceId,
          status: AdvanceStatus.ISSUED,
          settlementDueDate: dueDate,
          referenceDateIso: '2026-12-12',
          reminderDaysBefore: offsets,
        })
      ).toEqual([]);

      // 7 days before due -> 7d upcoming reminder
      expect(
        evaluateAdvanceDeadlineMilestones({
          advanceId,
          status: AdvanceStatus.ISSUED,
          settlementDueDate: dueDate,
          referenceDateIso: '2026-12-13',
          reminderDaysBefore: offsets,
        })
      ).toEqual([
        {
          type: NotificationType.ADVANCE_DEADLINE_UPCOMING,
          eventKey: 'advance:adv-101:deadline:upcoming:7:2026-12-20',
          settlementDueDateIso: '2026-12-20',
          reminderDaysBefore: 7,
        },
      ]);

      // 6 days before due -> still emits the 7d key (idempotent if day 7 ran, catch-up if day 7 was skipped)
      expect(
        evaluateAdvanceDeadlineMilestones({
          advanceId,
          status: AdvanceStatus.ISSUED,
          settlementDueDate: dueDate,
          referenceDateIso: '2026-12-14',
          reminderDaysBefore: offsets,
        })
      ).toEqual([
        {
          type: NotificationType.ADVANCE_DEADLINE_UPCOMING,
          eventKey: 'advance:adv-101:deadline:upcoming:7:2026-12-20',
          settlementDueDateIso: '2026-12-20',
          reminderDaysBefore: 7,
        },
      ]);

      // 3 days before due -> both 7d and 3d keys (7d skipped by DB unique constraint if already sent)
      expect(
        evaluateAdvanceDeadlineMilestones({
          advanceId,
          status: AdvanceStatus.ISSUED,
          settlementDueDate: dueDate,
          referenceDateIso: '2026-12-17',
          reminderDaysBefore: offsets,
        })
      ).toEqual([
        {
          type: NotificationType.ADVANCE_DEADLINE_UPCOMING,
          eventKey: 'advance:adv-101:deadline:upcoming:7:2026-12-20',
          settlementDueDateIso: '2026-12-20',
          reminderDaysBefore: 7,
        },
        {
          type: NotificationType.ADVANCE_DEADLINE_UPCOMING,
          eventKey: 'advance:adv-101:deadline:upcoming:3:2026-12-20',
          settlementDueDateIso: '2026-12-20',
          reminderDaysBefore: 3,
        },
      ]);

      // On due date -> ADVANCE_DEADLINE_DUE only
      expect(
        evaluateAdvanceDeadlineMilestones({
          advanceId,
          status: AdvanceStatus.ISSUED,
          settlementDueDate: dueDate,
          referenceDateIso: '2026-12-20',
          reminderDaysBefore: offsets,
        })
      ).toEqual([
        {
          type: NotificationType.ADVANCE_DEADLINE_DUE,
          eventKey: 'advance:adv-101:deadline:due:2026-12-20',
          settlementDueDateIso: '2026-12-20',
          reminderDaysBefore: null,
        },
      ]);

      // 1 day overdue -> ADVANCE_OVERDUE only
      expect(
        evaluateAdvanceDeadlineMilestones({
          advanceId,
          status: AdvanceStatus.ISSUED,
          settlementDueDate: dueDate,
          referenceDateIso: '2026-12-21',
          reminderDaysBefore: offsets,
        })
      ).toEqual([
        {
          type: NotificationType.ADVANCE_OVERDUE,
          eventKey: 'advance:adv-101:deadline:overdue:2026-12-20',
          settlementDueDateIso: '2026-12-20',
          reminderDaysBefore: null,
        },
      ]);
    });

    it('re-arms deadline eventKeys cleanly when settlementDueDate is extended', () => {
      const originalUpcoming = evaluateAdvanceDeadlineMilestones({
        advanceId: 'adv-ext',
        status: AdvanceStatus.ISSUED,
        settlementDueDate: '2026-12-20',
        referenceDateIso: '2026-12-13',
        reminderDaysBefore: [7, 3],
      });
      const extendedUpcoming = evaluateAdvanceDeadlineMilestones({
        advanceId: 'adv-ext',
        status: AdvanceStatus.ISSUED,
        settlementDueDate: '2027-01-10',
        referenceDateIso: '2027-01-03',
        reminderDaysBefore: [7, 3],
      });

      expect(originalUpcoming[0]?.eventKey).toBe('advance:adv-ext:deadline:upcoming:7:2026-12-20');
      expect(extendedUpcoming[0]?.eventKey).toBe('advance:adv-ext:deadline:upcoming:7:2027-01-10');
      expect(extendedUpcoming[0]?.eventKey).not.toBe(originalUpcoming[0]?.eventKey);

      const extendedOverdue = evaluateAdvanceDeadlineMilestones({
        advanceId: 'adv-ext',
        status: AdvanceStatus.ISSUED,
        settlementDueDate: '2027-01-10',
        referenceDateIso: '2027-01-12',
        reminderDaysBefore: [7, 3],
      });
      expect(extendedOverdue[0]?.eventKey).toBe('advance:adv-ext:deadline:overdue:2027-01-10');
    });

    it('ignores non-ISSUED advances and builds deterministic transition & budget keys', () => {
      expect(
        evaluateAdvanceDeadlineMilestones({
          advanceId: 'adv-settled',
          status: AdvanceStatus.SETTLED,
          settlementDueDate: '2026-12-01',
          referenceDateIso: '2026-12-13',
        })
      ).toEqual([]);

      expect(() => buildAdvanceDeadlineEventKey('adv-1', 'upcoming', '2026-12-20', 0)).toThrow(
        RangeError
      );
      expect(buildAdvanceTransitionEventKey('adv-1', 2, NotificationType.ADVANCE_SUBMITTED)).toBe(
        'advance:adv-1:2:ADVANCE_SUBMITTED'
      );
      expect(buildBudgetThresholdEventKey('bud-1', 'ent-1', 90)).toBe(
        'budget:bud-1:entry:ent-1:threshold:90'
      );
      expect(buildBudgetOverspendEventKey('bud-1', 'ent-2')).toBe(
        'budget:bud-1:entry:ent-2:overspend'
      );
    });
  });
});
