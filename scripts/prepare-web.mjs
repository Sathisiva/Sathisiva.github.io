import { copyFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDirectory = fileURLToPath(new URL('../', import.meta.url));
const outputDirectory = join(projectDirectory, 'dist');
const webFiles = [
  'index.html',
  'styles.css',
  'mobile.css',
  'app.js',
  'manifest.webmanifest',
  'favicon.svg',
  'service-worker.js'
];

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });

for (const file of webFiles) {
  await copyFile(join(projectDirectory, file), join(outputDirectory, file));
}
