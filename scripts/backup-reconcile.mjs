import { compose } from './backup-shared.mjs';

const [project] = process.argv.slice(2);
if (!project) throw new Error('Usage: node scripts/backup-reconcile.mjs <compose-project>');
const running = compose(project, ['ps', '--status', 'running', '-q', 'app'], { capture: true });
try {
  if (running) compose(project, ['stop', 'app']);
  compose(project, [
    'run',
    '--rm',
    '--no-deps',
    '-T',
    '--entrypoint',
    './node_modules/.bin/tsx',
    'app',
    'scripts/backup-reconcile-storage.ts',
  ]);
} finally {
  if (running) compose(project, ['start', 'app']);
}
