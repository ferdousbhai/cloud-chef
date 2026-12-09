import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(testsDir, '../../../..');
const oxlintBin = path.join(repoRoot, 'node_modules', '.bin', 'oxlint');

const plugin = 'anti-slop';
const configFile = 'oxlintrc.anti-slop.json';

function lintFixtures(configPath, fixturesDir) {
  let stdout;
  try {
    stdout = execFileSync(oxlintBin, ['--config', configPath, '--format', 'json', fixturesDir], {
      encoding: 'utf8'
    });
  } catch (error) {
    if (typeof error.stdout !== 'string' || error.stdout === '') throw error;
    stdout = error.stdout;
  }
  return JSON.parse(stdout).diagnostics;
}

function configuredRuleNames(configPath, plugin) {
  const prefix = `${plugin}/`;
  return Object.keys(JSON.parse(readFileSync(configPath, 'utf8')).rules)
    .filter((rule) => rule.startsWith(prefix))
    .map((rule) => rule.slice(prefix.length));
}

const failures = [];

const configPath = path.join(testsDir, configFile);
const fixturesDir = path.join(testsDir, 'fixtures', plugin);
const fixtureDirs = readdirSync(fixturesDir).sort();

for (const rule of configuredRuleNames(configPath, plugin)) {
  if (!fixtureDirs.includes(rule)) {
    failures.push(`${plugin}/${rule} is enabled in ${configFile} but has no fixture directory`);
  }
}

const diagnosticsByFile = new Map();
for (const diagnostic of lintFixtures(configPath, fixturesDir)) {
  const file = path.resolve(diagnostic.filename);
  const codes = diagnosticsByFile.get(file) ?? [];
  codes.push(diagnostic.code);
  diagnosticsByFile.set(file, codes);
}

for (const rule of fixtureDirs) {
  const ruleDir = path.join(fixturesDir, rule);
  const fixtures = readdirSync(ruleDir).sort();
  if (!fixtures.some((fixture) => fixture.startsWith('bad'))) {
    failures.push(`${plugin}/${rule} has no bad fixture proving the rule triggers`);
  }
  for (const fixture of fixtures) {
    const codes = diagnosticsByFile.get(path.join(ruleDir, fixture)) ?? [];
    const label = `${plugin}/${rule}/${fixture}`;
    if (fixture.startsWith('bad')) {
      if (!codes.includes(`${plugin}(${rule})`)) {
        failures.push(`${label} must trigger ${plugin}/${rule}; got: ${codes.join(', ') || 'no diagnostics'}`);
      }
    } else if (codes.length > 0) {
      failures.push(`${label} must lint clean; got: ${codes.join(', ')}`);
    }
  }
}

if (failures.length > 0) {
  console.error(`Anti-slop rule tests failed:\n${failures.map((failure) => `  - ${failure}`).join('\n')}`);
  process.exit(1);
}

console.log('Anti-slop rule tests passed.');
