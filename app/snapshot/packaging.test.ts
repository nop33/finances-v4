import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

function read(name: string): string {
  return readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8');
}

test('Docker image is multi-stage, packages app/, and compose publishes one port', () => {
  const dockerfile = read('Dockerfile');
  const compose = read('docker-compose.yml');
  const envExample = read('.env.example');

  assert.equal([...dockerfile.matchAll(/^FROM /gm)].length, 2);
  assert.match(dockerfile, /COPY app\//);
  assert.match(dockerfile, /dist\/http\/serve\.js/);
  assert.doesNotMatch(dockerfile, /COPY src /);
  assert.doesNotMatch(dockerfile, /REVIEW_TOKEN|SNAPSHOT_KEY|AES|cloudflared|cookie/i);
  assert.equal([...dockerfile.matchAll(/EXPOSE /g)].length, 1);
  assert.match(dockerfile, /EXPOSE 4321/);

  assert.match(compose, /ports:/);
  assert.equal([...compose.matchAll(/^\s+-\s+"/gm)].length, 1);
  assert.match(compose, /\$\{PORT:-4321\}:4321/);
  assert.doesNotMatch(compose, /REVIEW_TOKEN|SNAPSHOT_KEY|4322/);
  assert.match(compose, /AGENT_TOKEN/);
  assert.match(compose, /BIND_IP:-127\.0\.0\.1/);
  assert.match(compose, /\$\{DATA_DIR:-\.\/data\}:\/data/);
  assert.match(compose, /HOST:\s*"0\.0\.0\.0"/);

  assert.match(envExample, /AGENT_TOKEN=/);
  assert.match(envExample, /replace-with-a-long-random-token/);
  assert.match(envExample, /DATA_DIR=/);
  assert.doesNotMatch(envExample, /REVIEW_TOKEN|SNAPSHOT_KEY|GOOGLE|AES/i);
});
