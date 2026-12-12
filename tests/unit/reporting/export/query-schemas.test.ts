import { Branch } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import {
  parseCsvExportQuery,
  parseCsvExportSearchParams,
} from '@/modules/reporting/export/schemas';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';

function expectInvalidQuery(fn: () => unknown): void {
  try {
    fn();
    expect.fail('Expected AppError 400 INVALID_QUERY');
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).status).toBe(400);
    expect((err as AppError).code).toBe(ERROR_CODES.INVALID_QUERY);
  }
}

describe('G0-07 CSV Export Query Validation (Zod)', () => {
  it('accepts valid month with optional G0 project code and optional branch', () => {
    expect(parseCsvExportSearchParams(new URLSearchParams('project=ROSDC&month=2026-12'))).toEqual({
      project: 'ROSDC',
      month: '2026-12',
    });

    expect(
      parseCsvExportSearchParams(new URLSearchParams('project=MASTERCLASS&month=2027-01'))
    ).toEqual({
      project: 'MASTERCLASS',
      month: '2027-01',
    });

    expect(
      parseCsvExportSearchParams(new URLSearchParams('project=ROSPIN_ACADEMY&month=2026-03'))
    ).toEqual({
      project: 'ROSPIN_ACADEMY',
      month: '2026-03',
    });

    for (const officialProject of [
      'ROSPIN_SAT_1',
      'FAST_EXPO',
      'ADMIN_HQ',
      'RIVER_ROVER',
      'ROSPIN_SCHOOL',
      'FILIALA_CLUJ_NAPOCA',
      'OTHER',
    ]) {
      expect(
        parseCsvExportSearchParams(new URLSearchParams(`project=${officialProject}&month=2026-12`))
      ).toEqual({
        project: officialProject,
        month: '2026-12',
      });
    }

    // Finance UI "All projects" omits `project` param
    expect(parseCsvExportSearchParams(new URLSearchParams('month=2026-12'))).toEqual({
      month: '2026-12',
    });

    expect(
      parseCsvExportSearchParams(new URLSearchParams(`month=2026-12&branch=${Branch.CLUJ_NAPOCA}`))
    ).toEqual({
      month: '2026-12',
      branch: Branch.CLUJ_NAPOCA,
    });
  });

  it('rejects missing, malformed, or out-of-range month values with 400 INVALID_QUERY', () => {
    for (const qs of [
      '',
      'project=ROSDC',
      'month=2026-13',
      'month=2026-00',
      'month=2026-1',
      'month=26-12',
      'month=2026-12-01',
      'month=invalid',
      'month=1969-12',
    ]) {
      expectInvalidQuery(() => parseCsvExportSearchParams(new URLSearchParams(qs)));
    }
  });

  it('rejects unknown project codes, empty project values, duplicate keys, and unknown parameters', () => {
    for (const qs of [
      'month=2026-12&project=UNKNOWN',
      'month=2026-12&project=Masterclass',
      'month=2026-12&project=',
      'month=2026-12&branch=INVALID_BRANCH',
      'month=2026-12&format=xlsx',
      'month=2026-12&extra=1',
      'month=2026-12&month=2027-01',
    ]) {
      expectInvalidQuery(() => parseCsvExportSearchParams(new URLSearchParams(qs)));
    }

    expectInvalidQuery(() => parseCsvExportQuery({ month: '2026-12', project: 'BAD' }));
  });
});
