/**
 * Pure minor account-eligibility check for GDPR Art. 8 (<16 parental consent in Romania).
 * [PDF] p. 3 & p. 4; [DECISION] Technical Errata E04 (§5.2).
 *
 * - age < 16 AND parentalConsentRecorded === false -> REJECT (do not persist active User)
 * - age < 16 AND parentalConsentRecorded === true  -> ALLOW
 * - age >= 16                                      -> ALLOW under this specific rule
 *
 * Note: This module does NOT implement user registration and never collects real parent PII.
 */

export interface MinorEligibilityResult {
  readonly allowed: boolean;
  readonly ageYears: number | null;
  readonly reason:
    | 'ADULT_OR_16_PLUS'
    | 'MINOR_UNDER_16_WITH_CONSENT'
    | 'MINOR_UNDER_16_PARENTAL_CONSENT_REQUIRED'
    | 'BIRTH_DATE_NOT_PROVIDED';
}

export function calculateAgeYears(birthDate: Date, referenceDate: Date = new Date()): number {
  const refYear = referenceDate.getUTCFullYear();
  const refMonth = referenceDate.getUTCMonth();
  const refDay = referenceDate.getUTCDate();

  const birthYear = birthDate.getUTCFullYear();
  const birthMonth = birthDate.getUTCMonth();
  const birthDay = birthDate.getUTCDate();

  let age = refYear - birthYear;
  if (refMonth < birthMonth || (refMonth === birthMonth && refDay < birthDay)) {
    age -= 1;
  }
  return age;
}

export function checkMinorAccountEligibility(
  birthDate: Date | null | undefined,
  parentalConsentRecorded: boolean,
  referenceDate: Date = new Date()
): MinorEligibilityResult {
  if (!birthDate) {
    return {
      allowed: true,
      ageYears: null,
      reason: 'BIRTH_DATE_NOT_PROVIDED',
    };
  }

  const ageYears = calculateAgeYears(birthDate, referenceDate);

  if (ageYears < 16) {
    if (!parentalConsentRecorded) {
      return {
        allowed: false,
        ageYears,
        reason: 'MINOR_UNDER_16_PARENTAL_CONSENT_REQUIRED',
      };
    }
    return {
      allowed: true,
      ageYears,
      reason: 'MINOR_UNDER_16_WITH_CONSENT',
    };
  }

  return {
    allowed: true,
    ageYears,
    reason: 'ADULT_OR_16_PLUS',
  };
}
