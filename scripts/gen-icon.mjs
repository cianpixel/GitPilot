import sharp from 'sharp';
import { readFileSync, mkdirSync, copyFileSync, unlinkSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const svgPath = join(rootDir, 'icon.svg');
const iconsDir = join(rootDir, 'src-tauri', 'crates', 'app', 'icons');
const tempAppIconPng = join(rootDir, 'app-icon.png');

mkdirSync(iconsDir, { recursive: true });

console.log('Generating 1024x1024 base PNG from icon.svg using sharp...');
const svg = readFileSync(svgPath);

// Generate 1024x1024 PNG
await sharp(svg, { density: 300 })
  .resize(1024, 1024)
  .png()
  .toFile(tempAppIconPng);

copyFileSync(tempAppIconPng, join(iconsDir, 'icon.png'));

// Update public/favicon.svg
copyFileSync(svgPath, join(rootDir, 'public', 'favicon.svg'));

console.log('Generating multi-platform icons (ICO, ICNS, PNG sizes) with Tauri CLI...');
try {
  execSync(`npx tauri icon "${tempAppIconPng}" -o "${iconsDir}"`, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: true,
  });
} catch (err) {
  console.warn('Tauri icon CLI encountered an issue, falling back to sharp generation:', err.message);
  
  // Standard PNG sizes
  const sizes = [32, 64, 128, 256, 512];
  for (const size of sizes) {
    await sharp(svg, { density: 300 })
      .resize(size, size)
      .png()
      .toFile(join(iconsDir, `${size}x${size}.png`));
  }
  await sharp(svg, { density: 300 })
    .resize(256, 256)
    .png()
    .toFile(join(iconsDir, '128x128@2x.png'));
}

// Clean up temporary master PNG
if (existsSync(tempAppIconPng)) {
  unlinkSync(tempAppIconPng);
}

console.log('✓ App icons generated successfully in src-tauri/crates/app/icons!');
