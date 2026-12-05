import { EvaluatedInput, ParsedReference } from './models';

const ORDER_CONTEXT_VARS = new Set(['service.id', 'tenant.id', 'index', 'count']);

/**
 * Classifies a single ${...} inner expression without using complex regexes
 * or building regexes from uploaded text.
 */
export function classifyReferenceToken(raw: string, inner: string): ParsedReference {
  if (inner.startsWith('cfs.')) {
    const characteristic = inner.slice(4);
    if (characteristic.length > 0 && !characteristic.includes('${')) {
      return {
        raw,
        kind: 'characteristic',
        characteristic,
      };
    }
    return { raw, kind: 'other' };
  }

  if (inner.startsWith('rfs.')) {
    // Split on '.outputs.' rather than '.' so hyphenated and dotted names work reliably.
    const outputsMarker = '.outputs.';
    const outputsIdx = inner.indexOf(outputsMarker, 4);
    if (outputsIdx > 4) {
      const entryPart = inner.slice(4, outputsIdx);
      const outputName = inner.slice(outputsIdx + outputsMarker.length);
      if (outputName.length > 0 && !outputName.includes('${')) {
        const bracketIdx = entryPart.indexOf('[');
        if (bracketIdx === -1) {
          if (entryPart.length > 0 && !entryPart.includes(']')) {
            return {
              raw,
              kind: 'rfs_output',
              entry: entryPart,
              output: outputName,
            };
          }
        } else if (entryPart.endsWith(']') && bracketIdx > 0) {
          const entryName = entryPart.slice(0, bracketIdx);
          const indexExpr = entryPart.slice(bracketIdx + 1, -1);
          if (isSupportedIndexExpr(indexExpr)) {
            return {
              raw,
              kind: 'rfs_output',
              entry: entryName,
              output: outputName,
              indexExpr,
            };
          }
        }
      }
    }
    return { raw, kind: 'other' };
  }

  if (ORDER_CONTEXT_VARS.has(inner)) {
    return { raw, kind: 'context' };
  }

  return { raw, kind: 'other' };
}

function isSupportedIndexExpr(indexExpr: string): boolean {
  if (indexExpr === '${index}' || indexExpr === '*') {
    return true;
  }
  if (indexExpr.length === 0 || indexExpr.length > 10) {
    return false;
  }
  for (let i = 0; i < indexExpr.length; i++) {
    const code = indexExpr.charCodeAt(i);
    if (code < 48 || code > 57) {
      return false;
    }
  }
  return true;
}

interface TokenSpan {
  start: number;
  end: number;
  raw: string;
  inner: string;
}

/**
 * Linear O(N) scanner for balanced ${...} spans, supporting nested ${index}
 * inside ${rfs.entry[${index}].outputs.out}.
 */
export function scanTemplateTokens(text: string): TokenSpan[] {
  const spans: TokenSpan[] = [];
  let i = 0;
  const len = text.length;

  while (i < len - 1) {
    if (text[i] === '$' && text[i + 1] === '{') {
      const start = i;
      let depth = 1;
      let j = i + 2;
      while (j < len && depth > 0) {
        if (text[j] === '$' && j + 1 < len && text[j + 1] === '{') {
          depth++;
          j += 2;
        } else if (text[j] === '}') {
          depth--;
          j++;
        } else {
          j++;
        }
      }
      if (depth === 0) {
        spans.push({
          start,
          end: j,
          raw: text.slice(start, j),
          inner: text.slice(start + 2, j - 1),
        });
        i = j;
        continue;
      }
      // Unclosed '${' - advance safely
      i += 2;
    } else {
      i++;
    }
  }

  return spans;
}

export function formatScalarDisplay(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return JSON.stringify(value);
  }
  if (value instanceof Map) {
    const entries: string[] = [];
    for (const [k, v] of value.entries()) {
      entries.push(`${k}: ${formatScalarDisplay(v)}`);
    }
    return `{${entries.join(', ')}}`;
  }
  return String(value);
}

export function evaluateInputValue(value: unknown): EvaluatedInput {
  if (typeof value !== 'string') {
    return {
      rawText: formatScalarDisplay(value),
      kind: 'literal',
      references: [],
    };
  }

  const spans = scanTemplateTokens(value);
  if (spans.length === 0) {
    // Check if there's an unclosed '${' sequence
    if (value.includes('${')) {
      return {
        rawText: value,
        kind: 'other reference',
        references: [{ raw: value, kind: 'other' }],
      };
    }
    return {
      rawText: value,
      kind: 'literal',
      references: [],
    };
  }

  const references = spans.map((span) => classifyReferenceToken(span.raw, span.inner));

  if (spans.length === 1 && spans[0].start === 0 && spans[0].end === value.length) {
    const ref = references[0];
    if (ref.kind === 'characteristic') {
      return { rawText: value, kind: 'customer characteristic', references };
    }
    if (ref.kind === 'rfs_output') {
      return { rawText: value, kind: 'output of another entry', references };
    }
    if (ref.kind === 'context') {
      return { rawText: value, kind: 'order context', references };
    }
    return { rawText: value, kind: 'other reference', references };
  }

  return {
    rawText: value,
    kind: 'text template',
    references,
  };
}

export function extractReferencesFromText(value: unknown): ParsedReference[] {
  if (typeof value !== 'string') {
    return [];
  }
  const spans = scanTemplateTokens(value);
  return spans.map((span) => classifyReferenceToken(span.raw, span.inner));
}
