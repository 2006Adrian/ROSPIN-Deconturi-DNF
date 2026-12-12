import { describe, expect, it } from 'vitest';
import {
  ExpenseQueueQuerySchema,
  ExpenseRevisionSnapshotSchema,
  NotificationListQuerySchema,
  ReportExportV2QuerySchema,
} from '@/shared/validation/g2-schemas';

const line = {
  date: '2026-12-10',
  supplier: 'Papetărie Demo',
  documentType: 'FISCAL_RECEIPT',
  documentNumber: 'DEMO-1',
  amountMinor: 4550,
  attachmentCount: 1,
};
const snapshot = { project: 'ROSDC', branch: 'CLUJ_NAPOCA', totalMinor: 4550, lines: [line] };

describe('G2 frozen contracts', () => {
  it('accepts a submitted snapshot and rejects private fields at every allowed level', () => {
    expect(ExpenseRevisionSnapshotSchema.parse(snapshot)).toEqual(snapshot);
    for (const field of ['iban', 'ocrText', 'storageKey']) {
      expect(
        ExpenseRevisionSnapshotSchema.safeParse({ ...snapshot, [field]: 'fictional' }).success
      ).toBe(false);
      expect(
        ExpenseRevisionSnapshotSchema.safeParse({
          ...snapshot,
          lines: [{ ...line, [field]: 'fictional' }],
        }).success
      ).toBe(false);
    }
    expect(
      ExpenseRevisionSnapshotSchema.safeParse({
        ...snapshot,
        lines: [{ ...line, documentNumber: 'RO00.TEST.0000.0000.0000.1234' }],
      }).success
    ).toBe(false);
  });

  it('validates query bounds and preserves the CSV default', () => {
    expect(ReportExportV2QuerySchema.parse({ month: '2026-12' }).format).toBe('csv');
    expect(ReportExportV2QuerySchema.safeParse({ month: '2026-13', format: 'xlsx' }).success).toBe(
      false
    );
    expect(NotificationListQuerySchema.parse({ unread: 'false' }).unread).toBe(false);
    expect(ExpenseQueueQuerySchema.parse({ page: '2', q: ' paper ' })).toMatchObject({
      page: 2,
      pageSize: 25,
      q: 'paper',
      sort: 'createdAt',
      direction: 'desc',
    });
    expect(ExpenseQueueQuerySchema.safeParse({ pageSize: '9999' }).success).toBe(false);
  });
});
