/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { spawn } from 'node:child_process';
import path from 'node:path';
import type { Plugin } from 'vite';

export const DEV_WATCH_IGNORED = [
  '**/.worktrees/**',
  '**/.jj/**',
  '**/.direnv/**',
  '**/rust-math/target/**',
];

export function shouldTriggerMathBuild(root: string, file: string): boolean {
  const rel = path.relative(root, file).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }

  if (
    rel.startsWith('.worktrees/') ||
    rel.startsWith('.jj/') ||
    rel.startsWith('.direnv/') ||
    rel.startsWith('rust-math/target/')
  ) {
    return false;
  }

  if (
    rel.startsWith('rust-math/src/generated/') ||
    rel.startsWith('src/engine/generated/') ||
    rel.includes('/generated/') ||
    rel.endsWith('.bundled.wgsl')
  ) {
    return false;
  }

  return (
    (rel.startsWith('rust-math/src/') && rel.endsWith('.rs')) ||
    rel === 'rust-math/Cargo.toml' ||
    rel === 'schema/MemoryLayout.json' ||
    rel === 'scripts/compileLayoutSchema.js' ||
    rel === 'scripts/bundleShaders.js' ||
    (rel.startsWith('src/engine/shaders/') && rel.endsWith('.wgsl'))
  );
}

function watchRustMath(): Plugin {
  return {
    name: 'watch-rust-math',
    configureServer(server) {
      const root = server.config.root;
      server.watcher.add(path.resolve(root, 'rust-math/src'));
      server.watcher.add(path.resolve(root, 'rust-math/Cargo.toml'));
      server.watcher.add(path.resolve(root, 'schema/MemoryLayout.json'));
      server.watcher.add(path.resolve(root, 'scripts/compileLayoutSchema.js'));
      server.watcher.add(path.resolve(root, 'scripts/bundleShaders.js'));
      server.watcher.add(path.resolve(root, 'src/engine/shaders'));

      let isBuilding = false;
      let pendingBuild = false;

      const buildMath = () => {
        if (isBuilding) {
          pendingBuild = true;
          return;
        }
        isBuilding = true;
        console.log('\n[\x1b[36mrust-math\x1b[0m] Compiling...');

        const child = spawn('npm', ['run', 'build:deps'], {
          cwd: root,
          stdio: 'inherit',
          shell: true,
        });

        child.on('close', (code) => {
          isBuilding = false;
          if (code === 0) {
            console.log('[\x1b[32mrust-math\x1b[0m] Build successful.\n');
            server.ws.send({ type: 'full-reload' });
          } else {
            console.error(`[\x1b[31mrust-math\x1b[0m] Build failed with code ${code}\n`);
          }

          if (pendingBuild) {
            pendingBuild = false;
            buildMath();
          }
        });
      };

      server.watcher.on('change', (file) => {
        if (shouldTriggerMathBuild(root, file)) {
          buildMath();
        }
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: mode === 'test' ? [react()] : [react(), watchRustMath()],
  base: '/apeiron/',
  server: {
    watch: {
      ignored: DEV_WATCH_IGNORED,
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    exclude: ['node_modules', 'dist', '.direnv/**', '.worktrees/**'],
  },
}));
