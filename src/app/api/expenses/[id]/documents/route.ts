import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { parseListDocumentsQuery, pdfDocumentService } from '@/modules/reporting/pdf';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * GET /api/expenses/:id/documents
 * Lists numbered PDF documents & revision metadata for an authorized expense (`E05`).
 * Non-FINANCIAR viewers never receive VOIDED entries.
 */
export async function GET(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const query = parseListDocumentsQuery(new URL(request.url).searchParams);
    const documents = await pdfDocumentService.listForExpense(viewer, id, query);
    return jsonOk({ documents }, 200);
  } catch (err) {
    return jsonError(err);
  }
}

/**
 * POST /api/expenses/:id/documents
 * Generates a numbered PRE_PAYMENT (VERIFIED) or FINAL (PAID) PDF revision in PostgreSQL `bytea`.
 * Strictly scoped to FINANCIAR (`E15`) and protected by CSRF (`E08`) + optimistic locking (`E14`).
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const result = await pdfDocumentService.generateForExpense(viewer, id, rawBody);
    return jsonOk({ document: result.document }, result.created ? 201 : 200);
  } catch (err) {
    return jsonError(err);
  }
}
