const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');

const args = ['compose', '--env-file', '.env.docker.local'];
const projectOverrides = '.env.docker.project.local';
if (existsSync(projectOverrides)) args.push('--env-file', projectOverrides);

args.push(
  '-f', 'docker-compose.yml',
  '-f', 'compose.app.yml',
  '-f', 'compose.rabbitmq-cluster.yml',
  'up', '--build', '-d', '--wait',
);

const result = spawnSync('docker', args, { stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
