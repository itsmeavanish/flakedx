// ESLint 10 flat config. The compiler is pinned in package.json and shared
// with `npm run typecheck`; no rule here needs type information.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['.scratch/**', 'runs/**', 'coverage/**', 'dist/**', 'build/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
