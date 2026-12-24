import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StorybookConfig } from '@storybook/sveltekit';

/** Resolves a package's directory, so Storybook finds addons and the framework from this workspace in the monorepo. */
function getAbsolutePath(value: string): string {
  return dirname(fileURLToPath(import.meta.resolve(`${value}/package.json`)));
}

const config: StorybookConfig = {
  stories: ['../src/**/*.mdx', '../src/**/*.stories.@(js|ts|svelte)'],
  // Svelte CSF is built into the Svelte frameworks from Storybook 11; `@storybook/addon-svelte-csf` is no longer needed.
  addons: [getAbsolutePath('@chromatic-com/storybook'), getAbsolutePath('@storybook/addon-docs'), getAbsolutePath('@storybook/addon-a11y')],
  framework: {
    name: getAbsolutePath('@storybook/sveltekit'),
    options: {},
  },
  core: {
    disableTelemetry: true,
  },
};
export default config;
