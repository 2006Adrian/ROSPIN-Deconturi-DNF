import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { advancePdfDocumentService } from '@/modules/reporting/pdf/advance-pdf-document.service';
import { AppError, ERROR_CODES } from '@/shared/contracts/errors';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';
import { AdvanceIdParamsSchema } from '@/shared/validation/p2-advance-schemas';

type RouteContext = {
  params: Promise<{ id: string }>;
};

function parseAdvanceId(raw: { id: string }): string {
  const parsed = AdvanceIdParamsSchema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, ERROR_CODES.INVALID_QUERY, 'ID avans invalid.', {
      issues: parsed.error.issues,
    });
  }
  return parsed.data.id;
}

/**
 * GET /api/advances/:id/documents
 * Lists operational Advance PDF registry metadata (`AdvanceDocumentRegistryDto[]`) for an authorized viewer.
 * Auth -> Feature Flag (`ADVANCES_ENABLED`) -> RBAC (`assertCanViewAdvance`).
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const id = parseAdvanceId(await context.params);
    const documents = await advancePdfDocumentService.listForAdvance(viewer, id);
    return jsonOk({ documents }, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * POST /api/advances/:id/documents
 * Generates & archives an operational Advance PDF (`ADV-YYYY-NNNNNN`) in PostgreSQL `bytea`.
 * Auth -> CSRF -> Feature Flag (`ADVANCES_ENABLED`) -> RBAC (`assertCanGenerateAdvancePdf`) -> Zod.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    requireCsrf(request);
    assertFeatureEnabled('ADVANCES_ENABLED');
    const id = parseAdvanceId(await context.params);
    const rawBody = await readJsonBody(request);
    const result = await advancePdfDocumentService.generateForAdvance(viewer, id, rawBody);
    return jsonOk({ document: result.document }, result.created ? 201 : 200);
  } catch (err) {
    return jsonError(err);
  }
}
