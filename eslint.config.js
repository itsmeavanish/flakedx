// ESLint 10 flat config. The compiler is pinned in package.json and is shared
// with `npm run typecheck`; no rule here needs type information.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    // Local plans and the artifacts of Runs. A kept sandbox holds the Task's own code.
    ignores: ['.scratch/**', 'runs/**', 'tapes/**', '**/*.tape/**', 'coverage/**', 'dist/**', 'build/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Task and example workspaces hold plain .mjs children (Verifiers, the
    // scripted external Agent and its Tool runner), which the linter reads but
    // `no-undef` cannot know are Node scripts. The Node globals they use are
    // named by hand: no new dependency, and the list grows only when a
    // workspace actually uses another one.
    files: ['**/*.mjs'],
    languageOptions: {
      globals: { console: 'readonly', process: 'readonly', setTimeout: 'readonly' },
    },
  },
);
