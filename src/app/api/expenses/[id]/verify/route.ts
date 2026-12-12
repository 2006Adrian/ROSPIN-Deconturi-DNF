import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { getWorkflowService } from '@/modules/expenses/workflow-runtime';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/expenses/:id/verify
 * Verifies an APPROVED expense (`FINANCIAR` in scope, AC-3 no self-verification).
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const expense = await getWorkflowService().verify(viewer, id, rawBody);
    return jsonOk({ expense }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
