import type { Branch, Role } from '@prisma/client';

export interface ViewerRoleGrant {
  readonly role: Role;
  /** `null` means global scope across all five ROSPIN branches ([PDF] p. 4, E15). */
  readonly branch: Branch | null;
}

export interface AuthenticatedViewer {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly birthDate: Date | null;
  /** Informational profile branch only — NEVER grants permissions (E15). */
  readonly branch: Branch | null;
  readonly syntheticParentalConsentRecorded: boolean;
  readonly roles: readonly ViewerRoleGrant[];
}

export interface SessionTokenPayload {
  /** Unique session identifier (used to bind CSRF tokens to the active session, E08). */
  readonly sid: string;
  /** Authenticated seed user ID. */
  readonly uid: string;
  /** Issued-at Unix timestamp in seconds. */
  readonly iat: number;
  /** Expiration Unix timestamp in seconds. */
  readonly exp: number;
}
