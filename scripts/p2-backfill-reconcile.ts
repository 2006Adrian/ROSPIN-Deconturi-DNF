/**
 * P2-12 (#102) — Operational CLI for Historical Budget Backfill, Ledger Drift Verification,
 * and Feature-Flag Transition Safety Diagnostics.
 *
 * Usage:
 *   npx tsx scripts/p2-backfill-reconcile.ts --dry-run [--actor-id <userId>]
 *   npx tsx scripts/p2-backfill-reconcile.ts --apply --actor-id <userId>
 *   npx tsx scripts/p2-backfill-reconcile.ts --verify-drift
 *   npx tsx scripts/p2-backfill-reconcile.ts --check-flags \
 *     [--current-budgets=true|false] [--current-advances=true|false] \
 *     [--target-budgets=true|false] [--target-advances=true|false]
 *
 * Security invariants:
 * - Never logs IBANs, environment secrets, DATABASE_URL, or raw Prisma row payloads.
 * - Requires explicit `--actor-id` for `--apply`, defaulting to seeded `financiarGlobal`
 *   (`seed-user-financiar-global`) ONLY in non-production synthetic demo databases.
 */

import { PrismaClient } from '@prisma/client';
import { getFeatureFlags } from '../src/shared/contracts/feature-flags';
import {
  checkP2FlagTransitionSafety,
  type P2FlagState,
} from '../src/modules/reconciliation/flag-safety.service';
import {
  runHistoricalBudgetBackfill,
  verifyBudgetLedgerDrift,
} from '../src/modules/reconciliation/p2-backfill.service';

const SYNTHETIC_DEMO_FINANCIAR_ID = 'seed-user-financiar-global';
const SYNTHETIC_DEMO_FINANCIAR_EMAIL = 'financiar.global@example.com';

export type CliCommand = 'dry-run' | 'apply' | 'verify-drift' | 'check-flags' | 'help';

export interface ParsedCliArgs {
  readonly command: CliCommand;
  readonly actorId?: string;
  readonly currentBudgets?: boolean;
  readonly currentAdvances?: boolean;
  readonly targetBudgets?: boolean;
  readonly targetAdvances?: boolean;
}

function parseBoolOption(flagName: string, raw: string | undefined): boolean {
  const normalized = raw?.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new Error(`Invalid boolean value for ${flagName}: expected "true" or "false".`);
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let command: CliCommand | undefined;
  let actorId: string | undefined;
  let currentBudgets: boolean | undefined;
  let currentAdvances: boolean | undefined;
  let targetBudgets: boolean | undefined;
  let targetAdvances: boolean | undefined;

  const setCommand = (next: CliCommand): void => {
    if (command && command !== next) {
      throw new Error(`Conflicting commands specified: --${command} and --${next}.`);
    }
    command = next;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      return { command: 'help' };
    }
    if (arg === '--dry-run') {
      setCommand('dry-run');
      continue;
    }
    if (arg === '--apply') {
      setCommand('apply');
      continue;
    }
    if (arg === '--verify-drift') {
      setCommand('verify-drift');
      continue;
    }
    if (arg === '--check-flags') {
      setCommand('check-flags');
      continue;
    }
    if (arg === '--actor-id') {
      const nextVal = argv[i + 1];
      if (!nextVal || nextVal.startsWith('--')) {
        throw new Error('Missing value for --actor-id.');
      }
      actorId = nextVal.trim();
      i += 1;
      continue;
    }
    if (arg.startsWith('--actor-id=')) {
      actorId = arg.slice('--actor-id='.length).trim();
      continue;
    }
    if (arg.startsWith('--current-budgets=')) {
      currentBudgets = parseBoolOption('--current-budgets', arg.slice('--current-budgets='.length));
      continue;
    }
    if (arg.startsWith('--current-advances=')) {
      currentAdvances = parseBoolOption(
        '--current-advances',
        arg.slice('--current-advances='.length)
      );
      continue;
    }
    if (arg.startsWith('--target-budgets=')) {
      targetBudgets = parseBoolOption('--target-budgets', arg.slice('--target-budgets='.length));
      continue;
    }
    if (arg.startsWith('--target-advances=')) {
      targetAdvances = parseBoolOption('--target-advances', arg.slice('--target-advances='.length));
      continue;
    }

    throw new Error(`Unknown CLI argument: ${arg}`);
  }

  if (!command) {
    throw new Error(
      'Missing required mode: specify --dry-run, --apply, --verify-drift, or --check-flags.'
    );
  }

  return {
    command,
    actorId,
    currentBudgets,
    currentAdvances,
    targetBudgets,
    targetAdvances,
  };
}

async function resolveApplyActorId(
  prisma: PrismaClient,
  explicitActorId: string | undefined,
  env: Record<string, string | undefined>
): Promise<string> {
  if (explicitActorId && explicitActorId.length > 0) {
    return explicitActorId;
  }

  if (env.NODE_ENV === 'production') {
    throw new Error(
      'Missing required --actor-id for --apply (automatic synthetic demo actor fallback is disabled in production).'
    );
  }

  const seededDemoFinanciar = await prisma.user.findUnique({
    where: { id: SYNTHETIC_DEMO_FINANCIAR_ID },
    select: { id: true, email: true },
  });

  if (seededDemoFinanciar && seededDemoFinanciar.email === SYNTHETIC_DEMO_FINANCIAR_EMAIL) {
    console.error(
      `[p2-backfill-reconcile] No --actor-id provided; using synthetic demo actor "${SYNTHETIC_DEMO_FINANCIAR_ID}" (non-production demo DB only).`
    );
    return seededDemoFinanciar.id;
  }

  throw new Error(
    'Missing required --actor-id for --apply (seeded synthetic demo financiarGlobal user not found).'
  );
}

function printUsage(): void {
  console.log(
    [
      'P2 Financial Operations Backfill, Drift & Flag-Safety CLI (#102 / P2-12)',
      '',
      'Usage:',
      '  npx tsx scripts/p2-backfill-reconcile.ts --dry-run [--actor-id <userId>]',
      '  npx tsx scripts/p2-backfill-reconcile.ts --apply --actor-id <userId>',
      '  npx tsx scripts/p2-backfill-reconcile.ts --verify-drift',
      '  npx tsx scripts/p2-backfill-reconcile.ts --check-flags [--current-budgets=bool] [--current-advances=bool] [--target-budgets=bool] [--target-advances=bool]',
    ].join('\n')
  );
}

async function main(): Promise<number> {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.command === 'help') {
    printUsage();
    return 0;
  }

  const prisma = new PrismaClient();
  try {
    if (parsed.command === 'dry-run') {
      const actorId = parsed.actorId || SYNTHETIC_DEMO_FINANCIAR_ID;
      const report = await runHistoricalBudgetBackfill(prisma, {
        mode: 'dry-run',
        actorId,
      });
      console.log(JSON.stringify(report, null, 2));
      return 0;
    }

    if (parsed.command === 'apply') {
      const actorId = await resolveApplyActorId(prisma, parsed.actorId, process.env);
      const report = await runHistoricalBudgetBackfill(prisma, {
        mode: 'apply',
        actorId,
      });
      console.log(JSON.stringify(report, null, 2));
      return 0;
    }

    if (parsed.command === 'verify-drift') {
      const report = await verifyBudgetLedgerDrift(prisma);
      console.log(JSON.stringify(report, null, 2));
      return report.ok ? 0 : 1;
    }

    const envFlags = getFeatureFlags(process.env);
    const currentFlags: P2FlagState = {
      PROJECT_BUDGETS_ENABLED: parsed.currentBudgets ?? envFlags.PROJECT_BUDGETS_ENABLED,
      ADVANCES_ENABLED: parsed.currentAdvances ?? envFlags.ADVANCES_ENABLED,
    };
    const targetFlags: P2FlagState = {
      PROJECT_BUDGETS_ENABLED: parsed.targetBudgets ?? currentFlags.PROJECT_BUDGETS_ENABLED,
      ADVANCES_ENABLED: parsed.targetAdvances ?? currentFlags.ADVANCES_ENABLED,
    };

    const report = await checkP2FlagTransitionSafety(prisma, currentFlags, targetFlags);
    console.log(JSON.stringify(report, null, 2));
    return report.safeToProceed ? 0 : 2;
  } finally {
    await prisma.$disconnect();
  }
}

const isMain =
  typeof process !== 'undefined' &&
  Boolean(process.argv[1]) &&
  (process.argv[1]!.endsWith('p2-backfill-reconcile.ts') ||
    process.argv[1]!.endsWith('p2-backfill-reconcile.js'));

if (isMain) {
  main()
    .then((exitCode) => {
      process.exit(exitCode);
    })
    .catch((err: unknown) => {
      // Never print raw Prisma error objects or env vars that might contain IBANs/secrets.
      const safeMessage = err instanceof Error ? err.message : 'Unexpected CLI error.';
      console.error(`[p2-backfill-reconcile] Error: ${safeMessage}`);
      process.exit(1);
    });
}
