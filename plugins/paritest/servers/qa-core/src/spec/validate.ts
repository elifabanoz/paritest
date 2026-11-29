import { createHash } from 'node:crypto';
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import { parseDocument } from 'yaml';
import specSchema from '../../../../schema/spec.schema.json' with { type: 'json' };
import { platformApplies } from './platform.js';
import { STATUS_KEY, type Spec } from './types.js';

export const MAX_SPEC_BYTES = 256 * 1024;

export interface ValidationIssue {
  /** JSON Pointer into the spec, e.g. /steps/2/id. Empty string means the document root. */
  path: string;
  message: string;
  /** 1-based source position, when known (YAML syntax errors). */
  line?: number;
  column?: number;
}

export interface SpecValidationResult {
  valid: boolean;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  /** Present when valid. */
  spec?: Spec;
  /** sha256 of the canonical JSON form; formatting and key order do not change it. Present when valid. */
  hash?: string;
}

const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false });
const validateSchema = ajv.compile<Spec>(specSchema);

function schemaIssue(e: ErrorObject): ValidationIssue {
  let message = e.message ?? 'is invalid';
  const p = e.params as Record<string, unknown>;
  if (e.keyword === 'additionalProperties' && typeof p.additionalProperty === 'string') {
    message = `unknown property "${p.additionalProperty}"`;
  } else if (e.keyword === 'enum' && Array.isArray(p.allowedValues)) {
    message = `must be one of: ${(p.allowedValues as unknown[]).join(', ')}`;
  } else if (e.keyword === 'required' && typeof p.missingProperty === 'string') {
    message = `missing required property "${p.missingProperty}"`;
  }
  return { path: e.instancePath, message };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function specHash(spec: Spec): string {
  return createHash('sha256').update(canonicalJson(spec)).digest('hex');
}

const ptr = (...parts: (string | number)[]): string =>
  parts.map((p) => `/${String(p).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');

/** Cross-field checks the JSON Schema cannot express. */
function semanticChecks(spec: Spec): { errors: ValidationIssue[]; warnings: ValidationIssue[] } {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  const stepIds = new Map<string, number>();
  const observeKeys = new Map<string, string>(); // key -> step id
  spec.steps.forEach((step, i) => {
    const prev = stepIds.get(step.id);
    if (prev !== undefined) {
      errors.push({ path: ptr('steps', i, 'id'), message: `duplicate step id "${step.id}" (also used by /steps/${prev})` });
    } else {
      stepIds.set(step.id, i);
    }

    for (const key of Object.keys(step.observe ?? {})) {
      if (key === STATUS_KEY) {
        errors.push({ path: ptr('steps', i, 'observe', key), message: `"${STATUS_KEY}" is a reserved parity key and cannot be observed` });
        continue;
      }
      const owner = observeKeys.get(key);
      if (owner !== undefined) {
        errors.push({ path: ptr('steps', i, 'observe', key), message: `observe key "${key}" is already observed in step "${owner}"; keys must be unique per spec` });
      } else {
        observeKeys.set(key, step.id);
      }
    }

    for (const platform of Object.keys(step.platform_overrides ?? {})) {
      if (!platformApplies(spec.platforms, platform)) {
        errors.push({
          path: ptr('steps', i, 'platform_overrides', platform),
          message: `override for "${platform}", which matches none of the spec platforms [${spec.platforms.join(', ')}]`,
        });
      }
    }

    const checkRegex = (source: string | undefined, path: string) => {
      if (source === undefined) return;
      try {
        new RegExp(source);
      } catch (err) {
        errors.push({ path, message: `invalid regular expression: ${(err as Error).message}` });
      }
    };
    step.expect?.forEach((exp, j) => {
      checkRegex(exp.text?.match.matches, ptr('steps', i, 'expect', j, 'text', 'match', 'matches'));
      checkRegex(exp.url?.matches, ptr('steps', i, 'expect', j, 'url', 'matches'));
    });
  });

  const assertionIds = new Set<string>();
  spec.assertions?.forEach((a, i) => {
    if (assertionIds.has(a.id)) errors.push({ path: ptr('assertions', i, 'id'), message: `duplicate assertion id "${a.id}"` });
    assertionIds.add(a.id);
    a.evidence_from.forEach((stepId, j) => {
      if (!stepIds.has(stepId)) {
        errors.push({ path: ptr('assertions', i, 'evidence_from', j), message: `unknown step id "${stepId}"` });
      }
    });
  });

  const compared = new Set(spec.parity?.compare ?? []);
  if (spec.parity) {
    spec.parity.compare.forEach((key, i) => {
      if (key !== STATUS_KEY && !observeKeys.has(key)) {
        errors.push({ path: ptr('parity', 'compare', i), message: `"${key}" is neither an observe key nor "${STATUS_KEY}"` });
      }
    });
    spec.parity.expected_differences?.forEach((d, i) => {
      if (!compared.has(d.key)) {
        errors.push({ path: ptr('parity', 'expected_differences', i, 'key'), message: `"${d.key}" is not listed in parity.compare` });
      }
      d.platforms?.forEach((p, j) => {
        if (!platformApplies(spec.platforms, p)) {
          errors.push({ path: ptr('parity', 'expected_differences', i, 'platforms', j), message: `"${p}" matches none of the spec platforms` });
        }
      });
    });
    // A bare platform (`web`) covers all of its profiles, so it can still be compared with itself.
    if (spec.platforms.length < 2 && spec.platforms.every((p) => p.includes(':'))) {
      warnings.push({ path: ptr('parity'), message: 'parity is defined but the spec targets a single platform profile' });
    }
  }

  for (const [key, stepId] of observeKeys) {
    if (!compared.has(key)) {
      warnings.push({
        path: ptr('steps', stepIds.get(stepId)!, 'observe', key),
        message: `observe key "${key}" is not used in parity.compare`,
      });
    }
  }

  return { errors, warnings };
}

export function validateSpecYaml(yamlText: string): SpecValidationResult {
  if (Buffer.byteLength(yamlText, 'utf8') > MAX_SPEC_BYTES) {
    return { valid: false, errors: [{ path: '', message: `spec is larger than ${MAX_SPEC_BYTES} bytes` }], warnings: [] };
  }

  const doc = parseDocument(yamlText, { prettyErrors: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    return {
      valid: false,
      errors: doc.errors.map((e) => ({
        path: '',
        message: `YAML: ${e.message.split('\n')[0]}`,
        ...(e.linePos?.[0] ? { line: e.linePos[0].line, column: e.linePos[0].col } : {}),
      })),
      warnings: [],
    };
  }

  const data: unknown = doc.toJS({ maxAliasCount: 50 });
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { valid: false, errors: [{ path: '', message: 'spec must be a YAML mapping (object)' }], warnings: [] };
  }

  if (!validateSchema(data)) {
    return { valid: false, errors: (validateSchema.errors ?? []).map(schemaIssue), warnings: [] };
  }

  const { errors, warnings } = semanticChecks(data);
  if (errors.length > 0) return { valid: false, errors, warnings };
  return { valid: true, errors: [], warnings, spec: data, hash: specHash(data) };
}
