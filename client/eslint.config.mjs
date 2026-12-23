// A narrow lint gate: only the rules TypeScript and the tests cannot catch.
// Today that is React's rules of hooks — a hook called after an early return
// typechecks and renders fine until the branch flips, then React throws.
// Add rules here deliberately; this is not a style linter.
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {
    ignores: ['dist/**', '.output/**', '.nitro/**', '.tanstack/**', 'src/routeTree.gen.ts'],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { 'react-hooks': reactHooks },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
    },
  },
);
