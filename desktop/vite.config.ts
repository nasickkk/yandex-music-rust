import { defineConfig } from 'vite';

// Tauri's CSP only permits same-origin fonts. Emit even the smallest WOFF2
// subsets as files so that a build never needs data: URLs for fonts.
export default defineConfig({ build: { assetsInlineLimit: 0 } });
