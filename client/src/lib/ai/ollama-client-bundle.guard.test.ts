import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

// The Ollama gateway (lib/ai/ollama.ts) imports the `ollama` package, which
// is server-only weight: 44 KB and a fetch polyfill. A browser-facing file
// that value-imports a module which reaches the gateway ships all of it to
// the browser — a component importing a label constant from
// services/embeddings.ts did exactly that. This walks the import graph from
// every browser-facing file and fails if the gateway is reachable.
//
// Server-function files are skipped. TanStack Start compiles their handlers
// out of the client build, but keeps their module imports for side effects,
// so the `ollama` package still reaches the digest route's chunk through
// data/server-functions/digest.ts. That path predates the gateway (the
// services imported @tanstack/ai-ollama at module level) and needs a
// server-only import boundary to close; this guard covers the direct path,
// UI code importing a service that reaches the gateway.
// `import type` (and imports whose every name is a type) are erased.
const SRC = join(__dirname, '..', '..');
const GATEWAY = join(SRC, 'lib', 'ai', 'ollama.ts');
const SERVER_ONLY = [join(SRC, 'data', 'server-functions')];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return files(p);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [p] : [];
  });
}

function resolveImport(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('#/')) base = join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) base = resolve(dirname(from), spec);
  else return null; // a package: not ours to walk
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function valueImports(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const out: string[] = [];
  const re = /^\s*(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*['"]([^'"]+)['"]/gm;
  for (const m of src.matchAll(re)) {
    if (m[2]) continue; // import type … / export type …
    const names = m[3].match(/^\{([\s\S]*)\}$/)?.[1];
    if (names !== undefined) {
      const specs = names.split(',').map((s) => s.trim()).filter(Boolean);
      if (specs.length > 0 && specs.every((s) => s.startsWith('type '))) continue;
    }
    out.push(m[4]);
  }
  for (const m of src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) out.push(m[1]);
  return out;
}

function pathToGateway(entry: string): string[] | null {
  const seen = new Set<string>();
  const walk = (file: string, trail: string[]): string[] | null => {
    if (file === GATEWAY) return trail;
    if (seen.has(file) || SERVER_ONLY.some((d) => file.startsWith(d))) return null;
    seen.add(file);
    for (const spec of valueImports(file)) {
      const next = resolveImport(file, spec);
      if (!next) continue;
      const found = walk(next, [...trail, relative(SRC, next)]);
      if (found) return found;
    }
    return null;
  };
  return walk(entry, [relative(SRC, entry)]);
}

const browserFacing = [
  ...files(join(SRC, 'components')),
  ...files(join(SRC, 'routes')).filter((f) => !/[/\\]api\.[^/\\]*$/.test(f)),
];

describe('the Ollama gateway', () => {
  it('is not reachable from browser-facing code', () => {
    const leaks = browserFacing
      .map((f) => pathToGateway(f))
      .filter((trail): trail is string[] => trail !== null)
      .map((trail) => trail.join(' → '));
    expect(leaks).toEqual([]);
  });

  it('the walk does find a gateway import (the guard is not vacuous)', () => {
    expect(pathToGateway(join(SRC, 'lib', 'services', 'embeddings.ts'))).not.toBeNull();
  });
});
