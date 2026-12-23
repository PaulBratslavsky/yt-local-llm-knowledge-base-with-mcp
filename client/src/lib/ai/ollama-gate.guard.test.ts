import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Every Ollama call goes through the gate in lib/ai/ollama.ts, which bounds
// how many run at once, times them out and classifies their errors. A file
// that builds its own adapter or posts to Ollama directly is invisible to
// that limit — the state issue #20 was about. This fails if one comes back.
const SRC = join(__dirname, '..', '..');
const GATE_DIR = join(SRC, 'lib', 'ai');
const DIRECT_OLLAMA = [
  /createOllamaChat\s*\(/,
  /ollamaText\s*\(/,
  /new Ollama\s*\(/,
  /\$\{OLLAMA_HOST\}/,
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) return [];
    return [path];
  });
}

describe('Ollama calls', () => {
  it('all go through the gate in lib/ai', () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => !file.startsWith(GATE_DIR))
      .filter((file) => {
        const text = readFileSync(file, 'utf8');
        return DIRECT_OLLAMA.some((p) => p.test(text));
      })
      .map((file) => relative(SRC, file));
    expect(offenders, 'files calling Ollama outside the gate').toEqual([]);
  });

  // chat({ stream: false }) in @tanstack/ai 0.47 drops the run's error and
  // resolves '' — use collectText(chat({...})) from lib/ai/ollama instead.
  it('never use chat({ stream: false })', () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => !file.startsWith(GATE_DIR))
      .filter((file) => /stream:\s*false/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file));
    expect(offenders, 'files using stream: false').toEqual([]);
  });
});
