import { describe, expect, it } from 'vitest';
import schema from './schema.json';

// Why the last generation failed, kept on the row so it survives a restart
// of the app (the app's in-memory record expires after five minutes) and
// shows on cards that failed overnight. Text, because Ollama and Strapi
// error messages can run past 255 characters, and PostgreSQL stores a
// `string` as varchar(255).
describe('Video.summaryError', () => {
  it('is an optional text field', () => {
    const attr = (schema.attributes as Record<string, { type: string; required?: boolean }>).summaryError;
    expect(attr).toBeDefined();
    expect(attr.type).toBe('text');
    expect(attr.required ?? false).toBe(false);
  });
});
