import {defineConfig} from 'vite';

// The tuning worker loads the single-threaded MuJoCo WASM build as an ES module.
export default defineConfig({
  build: {rollupOptions: {input: ['index.html', 'examples/king-crab/station/index.html']}},
  worker: {format: 'es'},
});
