import type { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAuth } from '@/modules/auth/session';
import { budgetService } from '@/modules/budgets/budget.service';
import { jsonError, jsonOk } from '@/modules/expenses/http';
import { parseReadQuery } from '@/modules/read-models/query';
import { assertFeatureEnabled } from '@/shared/contracts/feature-flags';

const ProjectListQuerySchema = z
  .object({
    includeInactive: z
      .enum(['true', 'false'])
      .transform((v) => v === 'true')
      .optional(),
  })
  .strict();

/**
 * GET /api/projects
 * Returns persistent `Project` catalog entries ordered by `code` ascending
 * (`active = true` by default, or all projects when `?includeInactive=true`).
 */
export async function GET(request: Request): Promise<NextResponse> {
  try {
    await requireAuth(request);
    assertFeatureEnabled('PROJECT_BUDGETS_ENABLED');
    const query = parseReadQuery(request, ProjectListQuerySchema);
    const projects = await budgetService.listProjects({
      includeInactive: query.includeInactive,
    });
    return jsonOk({ projects }, 200);
  } catch (err) {
    return jsonError(err);
  }
}
