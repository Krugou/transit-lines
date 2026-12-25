import { defineConfig } from 'vite'
import pwa from './pwa-plugin.js';

// Relative base: works under /transit-lines/ on GitHub Pages and on a custom domain.
export default defineConfig({ plugins: [pwa()], base: './' })
