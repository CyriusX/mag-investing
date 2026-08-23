import { spawnSync } from 'node:child_process';

const compose = ['compose', '-p', 'mag-investing-e2e', '-f', 'docker-compose.e2e.yml'];
const environment = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://mag:mag@localhost:15432/mag_e2e?schema=public',
  REDIS_URL: 'redis://localhost:16379',
  ADMIN_API_KEY: 'e2e-admin-api-key',
  CVM_BASE_URL: 'https://dados.cvm.gov.br/dados',
  CVM_IPE_SYNC_YEARS: '2',
  CVM_FINANCIAL_SYNC_YEARS: '5',
  RAW_STORAGE_PATH: './tmp/e2e-storage',
  RUN_E2E: 'true',
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', env: environment, shell: process.platform === 'win32', ...options });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
}

try {
  run('docker', [...compose, 'up', '-d', '--wait']);
  run(process.platform === 'win32' ? 'node_modules\\.bin\\prisma.cmd' : 'node_modules/.bin/prisma', ['migrate', 'deploy']);
  run(process.platform === 'win32' ? 'node_modules\\.bin\\vitest.cmd' : 'node_modules/.bin/vitest', ['run', '--no-file-parallelism', 'src/contexts/regulatory/integrations/cvm/cvm.e2e.test.ts', 'src/contexts/market/integrations/b3/b3.e2e.test.ts']);
} finally {
  spawnSync('docker', [...compose, 'down', '--volumes'], { stdio: 'inherit', shell: process.platform === 'win32' });
}
