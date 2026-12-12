import { describe, expect, it } from 'vitest';
import {
  AppError,
  ERROR_CODES,
  G0_DEMO_PROJECTS,
  getFeatureFlags,
  isValidG0ProjectCode,
  toErrorResponse,
} from '@/shared/contracts';

describe('G0-01 Frozen Contracts', () => {
  it('defaults all G1/G2 feature flags to false in G0 minimal profile', () => {
    const flags = getFeatureFlags({});
    expect(flags).toEqual({
      OCR_ENABLED: false,
      PDF_EXTRACTION_ENABLED: false,
      DUPLICATE_REVIEW_ENABLED: false,
      AUTO_REDACTION_ENABLED: false,
      PROJECT_BUDGETS_ENABLED: false,
      ADVANCES_ENABLED: false,
      XLSX_EXPORT_ENABLED: false,
      NOTIFICATIONS_ENABLED: false,
    });
  });

  it('enables flags only when explicitly set to true', () => {
    const flags = getFeatureFlags({
      OCR_ENABLED: 'true',
      PROJECT_BUDGETS_ENABLED: 'FALSE',
      ADVANCES_ENABLED: '1',
    });
    expect(flags.OCR_ENABLED).toBe(true);
    expect(flags.PROJECT_BUDGETS_ENABLED).toBe(false);
    expect(flags.ADVANCES_ENABLED).toBe(false);
  });

  it('provides static fictional G0 demo project catalog compatible with V1 string/code', () => {
    expect(G0_DEMO_PROJECTS.length).toBeGreaterThanOrEqual(2);
    expect(isValidG0ProjectCode('ROSDC')).toBe(true);
    expect(isValidG0ProjectCode('MASTERCLASS')).toBe(true);
    expect(isValidG0ProjectCode('UNKNOWN_PROJECT')).toBe(false);
    expect(isValidG0ProjectCode('')).toBe(false);
  });

  it('serializes AppError without stack traces and masks unexpected errors', () => {
    const err = new AppError(
      403,
      ERROR_CODES.SELF_APPROVAL_FORBIDDEN,
      'Cannot approve own expense'
    );
    expect(toErrorResponse(err)).toEqual({
      status: 403,
      body: {
        error: {
          code: 'SELF_APPROVAL_FORBIDDEN',
          message: 'Cannot approve own expense',
        },
      },
    });

    const generic = toErrorResponse(new Error('Internal DB password leak'));
    expect(generic.status).toBe(500);
    expect(generic.body.error.code).toBe('INTERNAL_ERROR');
    expect(generic.body.error.message).not.toContain('password');
  });
});
