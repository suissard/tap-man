import { describe, expect, it } from 'vitest';

async function loadNodeModules() {
  const fsMod = 'node:fs';
  const osMod = 'node:os';
  const pathMod = 'node:path';
  const cpMod = 'node:child_process';
  const fs = (await import(/* @vite-ignore */ fsMod)) as {
    mkdtempSync: (prefix: string) => string;
    mkdirSync: (p: string, opts?: { recursive?: boolean }) => void;
    writeFileSync: (p: string, content: string) => void;
    rmSync: (p: string, opts?: { recursive?: boolean; force?: boolean }) => void;
    existsSync: (p: string) => boolean;
  };
  const os = (await import(/* @vite-ignore */ osMod)) as { tmpdir: () => string };
  const path = (await import(/* @vite-ignore */ pathMod)) as {
    join: (...parts: string[]) => string;
    resolve: (...parts: string[]) => string;
  };
  const cp = (await import(/* @vite-ignore */ cpMod)) as {
    spawnSync: (
      cmd: string,
      args: string[],
      opts?: { encoding: string },
    ) => { status: number | null; stdout: string; stderr: string };
  };
  return { fs, os, path, cp };
}

describe('Script check-bundle-split.mjs', () => {
  it('échoue sur un dist fabriqué contenant un modulepreload VR et réussit sur le dist réel', async () => {
    const { fs, os, path, cp } = await loadNodeModules();
    const scriptPath = path.resolve('scripts/check-bundle-split.mjs');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tapman-split-'));

    try {
      const assetsDir = path.join(tmpDir, 'assets');
      fs.mkdirSync(assetsDir, { recursive: true });
      fs.writeFileSync(path.join(assetsDir, 'index-fake.js'), 'console.log("entry");');
      fs.writeFileSync(path.join(assetsDir, 'InGameApp-fake.js'), 'export class WebGLRenderer {}');
      fs.writeFileSync(
        path.join(tmpDir, 'index.html'),
        `<!doctype html><html><head>
          <link rel="modulepreload" href="./assets/InGameApp-fake.js">
          <script type="module" src="./assets/index-fake.js"></script>
        </head><body></body></html>`,
      );

      const preloadRes = cp.spawnSync('node', [scriptPath, tmpDir], { encoding: 'utf8' });
      expect(preloadRes.status).not.toBe(0);
      expect(preloadRes.stderr).toContain('modulepreload');

      // Vérifie également le rejet d'un import statique direct depuis le chunk d'entrée.
      fs.writeFileSync(
        path.join(tmpDir, 'index.html'),
        `<!doctype html><html><head>
          <script type="module" src="./assets/index-fake.js"></script>
        </head><body></body></html>`,
      );
      fs.writeFileSync(path.join(assetsDir, 'index-fake.js'), 'import"./InGameApp-fake.js";');
      const staticRes = cp.spawnSync('node', [scriptPath, tmpDir], { encoding: 'utf8' });
      expect(staticRes.status).not.toBe(0);
      expect(staticRes.stderr).toContain('importe statiquement');

      // Vérifie le succès sur le dist réel (s'il est présent).
      const realDist = path.resolve('dist');
      if (fs.existsSync(path.join(realDist, 'index.html'))) {
        const realRes = cp.spawnSync('node', [scriptPath, realDist], { encoding: 'utf8' });
        expect(realRes.status).toBe(0);
        expect(realRes.stdout).toContain('OK');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
