import type { NextResponse } from 'next/server';
import { requireCsrf } from '@/modules/auth/csrf';
import { requireAuth } from '@/modules/auth/session';
import { jsonError, jsonOk, readJsonBody } from '@/modules/expenses/http';
import { getWorkflowService } from '@/modules/expenses/workflow-runtime';
import { parsePayExpenseInput } from '@/shared/validation/p2-advance-schemas';

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * POST /api/expenses/:id/pay
 * Marks a VERIFIED expense as terminal PAID (`FINANCIAR` in scope, manual demo record, AC-3).
 * Backward-compatible `{ version }` or `{ version, settlementConfirmation }` for advance-linked expenses.
 */
export async function POST(request: Request, context: RouteContext): Promise<NextResponse> {
  try {
    requireCsrf(request);
    const { viewer } = await requireAuth(request);
    const { id } = await context.params;
    const rawBody = await readJsonBody(request);
    const parsed = parsePayExpenseInput(rawBody);
    const expense = await getWorkflowService().pay(
      viewer,
      id,
      { version: parsed.version },
      {
        metadata:
          parsed.settlementConfirmation !== undefined
            ? { settlementConfirmation: parsed.settlementConfirmation }
            : undefined,
      }
    );
    return jsonOk({ expense }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
