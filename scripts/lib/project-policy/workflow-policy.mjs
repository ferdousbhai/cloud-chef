import { z } from 'zod';

const stringSchema = z.string();
const stagingPattern = /\bstaging\b/i;
const localEnvPattern =
  /(?:^|\s)--env-file(?:[=\s]|$)|(?:^|[\s"'`])(?:\.env(?:\.[\w.-]+)?|\.dev\.vars(?:\.[\w.-]+)?)(?=$|[\s"'`])/;

export function findMissingCommandSteps(command, label, steps) {
  const parsed = stringSchema.safeParse(command);
  if (!parsed.success) {
    return [`${label} must be configured.`];
  }
  const text = parsed.data;
  const errors = [];
  let cursor = -1;
  for (const step of steps) {
    const index = text.indexOf(step, cursor + 1);
    if (index === -1) {
      errors.push(`${label} must run ${JSON.stringify(step)} in order.`);
    } else {
      cursor = index;
    }
  }
  return errors;
}

export function findMissingProvisionScriptPatternErrors(content, label, requiredPatterns) {
  return requiredPatterns
    .filter(({ pattern }) => !pattern.test(content))
    .map(({ description }) => `${label} must ${description}.`);
}

export function startsLocalDevServer(content) {
  return /\b(?:wrangler|cf)\s+dev\b|\bvite\s+(?:--host|dev)\b/.test(content);
}

export function targetsStaging(...values) {
  return values.some((value) => stagingPattern.test(value));
}

export function loadsLocalEnvFiles(content) {
  return localEnvPattern.test(content);
}
