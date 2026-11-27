import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectDirectory = fileURLToPath(new URL('../', import.meta.url));
const outputDirectory = join(projectDirectory, 'dist');
const webFiles = [
  'index.html',
  'styles.css',
  'mobile.css',
  'invoice.css',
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

const supabaseConfig = {
  url: process.env.MRB_SUPABASE_URL || '',
  publishableKey: process.env.MRB_SUPABASE_PUBLISHABLE_KEY || ''
};
await writeFile(
  join(outputDirectory, 'supabase-config.js'),
  `window.MRB_SUPABASE_CONFIG = ${JSON.stringify(supabaseConfig)};\n`
);
