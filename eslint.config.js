// ESLint 10 flat config. The compiler is pinned in package.json and shared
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
);
