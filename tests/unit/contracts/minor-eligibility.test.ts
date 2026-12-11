import { describe, expect, it } from 'vitest';
import {
  calculateAgeYears,
  checkMinorAccountEligibility,
} from '@/shared/contracts/minor-eligibility';

describe('E04 — Minor account eligibility (<16 parental consent rule)', () => {
  const referenceDate = new Date(Date.UTC(2026, 11, 12)); // 2026-12-12

  it('rejects a 15-year-old minor without parental consent without persisting any User', () => {
    const birthDate15 = new Date(Date.UTC(2011, 5, 15)); // 15 years old
    const result = checkMinorAccountEligibility(birthDate15, false, referenceDate);

    expect(result.ageYears).toBe(15);
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('MINOR_UNDER_16_PARENTAL_CONSENT_REQUIRED');
  });

  it('allows a 15-year-old minor when synthetic parental consent is recorded', () => {
    const birthDate15 = new Date(Date.UTC(2011, 5, 15));
    const result = checkMinorAccountEligibility(birthDate15, true, referenceDate);

    expect(result.ageYears).toBe(15);
    expect(result.allowed).toBe(true);
    expect(result.reason).toBe('MINOR_UNDER_16_WITH_CONSENT');
  });

  it('allows a 17-year-old minor regardless of under-16 parental consent flag', () => {
    const birthDate17 = new Date(Date.UTC(2009, 5, 15));
    const result = checkMinorAccountEligibility(birthDate17, false, referenceDate);

    expect(result.ageYears).toBe(17);
    expect(result.allowed).toBe(true);
    expect(result.reason).toBe('ADULT_OR_16_PLUS');
  });

  it('handles exact 16th birthday boundary accurately', () => {
    const turns16Today = new Date(Date.UTC(2010, 11, 12));
    const turns16Tomorrow = new Date(Date.UTC(2010, 11, 13));

    expect(calculateAgeYears(turns16Today, referenceDate)).toBe(16);
    expect(checkMinorAccountEligibility(turns16Today, false, referenceDate).allowed).toBe(true);

    expect(calculateAgeYears(turns16Tomorrow, referenceDate)).toBe(15);
    expect(checkMinorAccountEligibility(turns16Tomorrow, false, referenceDate).allowed).toBe(false);
  });

  it('allows when optional birthDate is omitted', () => {
    const result = checkMinorAccountEligibility(null, false, referenceDate);
    expect(result.allowed).toBe(true);
    expect(result.ageYears).toBeNull();
    expect(result.reason).toBe('BIRTH_DATE_NOT_PROVIDED');
  });
});
