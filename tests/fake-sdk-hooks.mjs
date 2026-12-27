// tests/fake-sdk-hooks.mjs – module hook: '@anthropic-ai/claude-agent-sdk' → tests/fake-sdk.mjs. Use before importing any server module:
//   import { register } from 'node:module'; register('./fake-sdk-hooks.mjs', import.meta.url);
const FAKE = new URL('./fake-sdk.mjs', import.meta.url).href;
export const resolve = (specifier, context, next) => (specifier === '@anthropic-ai/claude-agent-sdk' ? { url: FAKE, shortCircuit: true } : next(specifier, context));
