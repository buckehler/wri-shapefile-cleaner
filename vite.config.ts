import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Relative base './' works seamlessly on both GitHub Pages (https://<org>.github.io/<repo>/)
// and custom domains or local preview without hardcoding a repo name.
export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
