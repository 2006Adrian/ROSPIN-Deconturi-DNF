/**
 * POST /api/notifications/scan-deadlines
 *
 * Authorized staff trigger for idempotent advance deadline notifications (#101 / P2-11, ADR-0005 §4.2).
 * Restricted to `FINANCIAR` or `COORDONATOR_FILIALA` within their authorized E15 branch scope
 * (`VOLUNTAR` and read-only `ADMIN` are denied with `403 FORBIDDEN`).
 */

import { Role } from '@prisma/client';
import { resolveRoleScope } from '@/modules/auth/branch-scope';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { scanAdvanceDeadlines } from '@/modules/notifications/advance-deadline-scanner.service';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

export async function POST(request: Request) {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled(['ADVANCES_ENABLED', 'NOTIFICATIONS_ENABLED']);

    const financeScope = resolveRoleScope(viewer, Role.FINANCIAR);
    const coordinatorScope = resolveRoleScope(viewer, Role.COORDONATOR_FILIALA);
    const authorizedBranches = [
      ...new Set([...financeScope.allowedBranches, ...coordinatorScope.allowedBranches]),
    ];

    if (authorizedBranches.length === 0) {
      throw new AppError(
        403,
        ERROR_CODES.FORBIDDEN,
        'Scanarea termenelor de avans este permisă exclusiv rolurilor FINANCIAR sau COORDONATOR_FILIALA.'
      );
    }

    const result = await scanAdvanceDeadlines({ branches: authorizedBranches });
    return jsonOk({
      scannedCount: result.scannedCount,
      createdCount: result.createdCount,
    });
  } catch (error) {
    return jsonError(error);
  }
}
