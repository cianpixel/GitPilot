import sharp from 'sharp';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const outDir = join(rootDir, 'dist-previews');
mkdirSync(outDir, { recursive: true });

const softOrangeThemes = [
  {
    id: '1-peach-velvet',
    name: '1. Peach Velvet (Cam Đào Pastel Dịu Ngọt)',
    desc: 'Tone cam đào sữa mịn màng, cực kỳ êm mắt, viền cam ấm và mắt hổ phách.',
    visorGrad: `<linearGradient id="visorTheme" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFF5EE"/>
      <stop offset="35%" stop-color="#FED7AA"/>
      <stop offset="75%" stop-color="#FDBA74"/>
      <stop offset="100%" stop-color="#FB923C"/>
    </linearGradient>`,
    visorInner: '#FB923C',
    visorStroke: '#FDBA74',
    shellGrad: `<linearGradient id="ceramicShell" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="60%" stop-color="#F8FAFC"/><stop offset="100%" stop-color="#E2E8F0"/>
    </linearGradient>`,
    accent1: '#FB923C',
    accent2: '#00F2FE',
    eyeOuter: '#C2410C',
    eyeGlow: `<radialGradient id="eyeGlow" cx="35%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="35%" stop-color="#FFF7ED"/><stop offset="75%" stop-color="#EA580C"/><stop offset="100%" stop-color="#9A3412"/>
    </radialGradient>`,
    blush: '#F87171'
  },
  {
    id: '2-warm-apricot',
    name: '2. Warm Apricot (Cam Mơ Ánh Nắng Ấm Áp)',
    desc: 'Dải màu cam mơ nhạt chuyển dần sang vàng cam ấm, tươi sáng nhưng không chói.',
    visorGrad: `<linearGradient id="visorTheme" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFBEB"/>
      <stop offset="40%" stop-color="#FEF08A"/>
      <stop offset="75%" stop-color="#FDBA74"/>
      <stop offset="100%" stop-color="#F97316"/>
    </linearGradient>`,
    visorInner: '#F97316',
    visorStroke: '#FBBF24',
    shellGrad: `<linearGradient id="ceramicShell" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="60%" stop-color="#F8FAFC"/><stop offset="100%" stop-color="#E2E8F0"/>
    </linearGradient>`,
    accent1: '#F97316',
    accent2: '#0284C7',
    eyeOuter: '#9A3412',
    eyeGlow: `<radialGradient id="eyeGlow" cx="35%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="35%" stop-color="#FEF3C7"/><stop offset="75%" stop-color="#EA580C"/><stop offset="100%" stop-color="#7C2D12"/>
    </radialGradient>`,
    blush: '#FB7185'
  },
  {
    id: '3-creamy-sunset',
    name: '3. Creamy Sunset (Cam Sữa Hoàng Hôn)',
    desc: 'Tone cam sữa phớt hồng nhẹ nhàng như bầu trời hoàng hôn êm ả.',
    visorGrad: `<linearGradient id="visorTheme" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFF1F2"/>
      <stop offset="35%" stop-color="#FFE4E6"/>
      <stop offset="70%" stop-color="#FED7AA"/>
      <stop offset="100%" stop-color="#FB923C"/>
    </linearGradient>`,
    visorInner: '#FB923C',
    visorStroke: '#FDA4AF',
    shellGrad: `<linearGradient id="ceramicShell" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="60%" stop-color="#F8FAFC"/><stop offset="100%" stop-color="#E2E8F0"/>
    </linearGradient>`,
    accent1: '#FB7185',
    accent2: '#38BDF8',
    eyeOuter: '#9F1239',
    eyeGlow: `<radialGradient id="eyeGlow" cx="35%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="35%" stop-color="#FFF1F2"/><stop offset="75%" stop-color="#E11D48"/><stop offset="100%" stop-color="#881337"/>
    </radialGradient>`,
    blush: '#F43F5E'
  },
  {
    id: '4-honey-glow',
    name: '4. Honey Orange (Cam Mật Ong Trong Trẻo)',
    desc: 'Tone vàng cam mật ong nhạt, trong suốt và thanh lịch.',
    visorGrad: `<linearGradient id="visorTheme" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FEFCE8"/>
      <stop offset="35%" stop-color="#FEF08A"/>
      <stop offset="70%" stop-color="#FDE047"/>
      <stop offset="100%" stop-color="#F59E0B"/>
    </linearGradient>`,
    visorInner: '#F59E0B',
    visorStroke: '#FDE047',
    shellGrad: `<linearGradient id="ceramicShell" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="60%" stop-color="#F8FAFC"/><stop offset="100%" stop-color="#E2E8F0"/>
    </linearGradient>`,
    accent1: '#F59E0B',
    accent2: '#06B6D4',
    eyeOuter: '#78350F',
    eyeGlow: `<radialGradient id="eyeGlow" cx="35%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="35%" stop-color="#FEF3C7"/><stop offset="75%" stop-color="#D97706"/><stop offset="100%" stop-color="#78350F"/>
    </radialGradient>`,
    blush: '#FB923C'
  },
  {
    id: '5-milky-coral',
    name: '5. Milky Coral (San Hô Sữa Nhẹ Nhàng)',
    desc: 'Tone cam san hô nhạt phớt kem, hài hòa tự nhiên tuyệt đối với mũ trắng sứ.',
    visorGrad: `<linearGradient id="visorTheme" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFF7ED"/>
      <stop offset="40%" stop-color="#FFEDD5"/>
      <stop offset="75%" stop-color="#FED7AA"/>
      <stop offset="100%" stop-color="#F97316"/>
    </linearGradient>`,
    visorInner: '#F97316',
    visorStroke: '#FED7AA',
    shellGrad: `<linearGradient id="ceramicShell" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="60%" stop-color="#F8FAFC"/><stop offset="100%" stop-color="#E2E8F0"/>
    </linearGradient>`,
    accent1: '#F97316',
    accent2: '#00F2FE',
    eyeOuter: '#9A3412',
    eyeGlow: `<radialGradient id="eyeGlow" cx="35%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="35%" stop-color="#FFF7ED"/><stop offset="75%" stop-color="#EA580C"/><stop offset="100%" stop-color="#7C2D12"/>
    </radialGradient>`,
    blush: '#FB7185'
  },
  {
    id: '6-soft-git-flame',
    name: '6. Soft Git Gradient (Cam Git Tinh Giảm)',
    desc: 'Giữ nhận diện Git nguyên bản nhưng giảm độ gắt, tạo hiệu ứng mượt mà dịu mắt.',
    visorGrad: `<linearGradient id="visorTheme" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFE4D6"/>
      <stop offset="35%" stop-color="#FFBD9B"/>
      <stop offset="75%" stop-color="#FF8A5B"/>
      <stop offset="100%" stop-color="#F05032"/>
    </linearGradient>`,
    visorInner: '#F05032',
    visorStroke: '#FFBD9B',
    shellGrad: `<linearGradient id="ceramicShell" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="60%" stop-color="#F8FAFC"/><stop offset="100%" stop-color="#E2E8F0"/>
    </linearGradient>`,
    accent1: '#F05032',
    accent2: '#38BDF8',
    eyeOuter: '#7C2D12',
    eyeGlow: `<radialGradient id="eyeGlow" cx="35%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="35%" stop-color="#FFF7ED"/><stop offset="75%" stop-color="#C2410C"/><stop offset="100%" stop-color="#7C2D12"/>
    </radialGradient>`,
    blush: '#F43F5E'
  }
];

function buildSvg(t) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="50 50 924 840" width="100%" height="100%">
  <defs>
    ${t.shellGrad}
    <linearGradient id="headbandGrad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="50%" stop-color="#F1F5F9"/><stop offset="100%" stop-color="#CBD5E1"/>
    </linearGradient>
    ${t.visorGrad}
    <radialGradient id="visorInner" cx="50%" cy="40%" r="60%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.6"/>
      <stop offset="50%" stop-color="${t.visorInner}" stop-opacity="0.15"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.05"/>
    </radialGradient>
    <linearGradient id="glassSheen" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.55"/>
      <stop offset="45%" stop-color="#FFFFFF" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="earcupBright" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFFFFF"/><stop offset="50%" stop-color="#F1F5F9"/><stop offset="100%" stop-color="#E2E8F0"/>
    </linearGradient>
    ${t.eyeGlow}
    <filter id="neonPop" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="8" result="blur"/>
      <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
    <filter id="cleanShadow" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="20" stdDeviation="18" flood-color="#64748B" flood-opacity="0.30"/>
    </filter>
  </defs>

  <!-- 1. Headset Top Arch -->
  <g filter="url(#cleanShadow)">
    <path d="M 470,140 L 512,80 L 554,140 Z" fill="${t.accent1}"/>
    <circle cx="512" cy="80" r="12" fill="${t.accent2}" filter="url(#neonPop)"/>
    <path d="M 170,450 C 170,150 854,150 854,450" fill="none" stroke="url(#headbandGrad)" stroke-width="52" stroke-linecap="round"/>
    <path d="M 170,450 C 170,150 854,150 854,450" fill="none" stroke="#FFFFFF" stroke-width="20" stroke-linecap="round"/>
    <path d="M 270,220 C 370,160 654,160 754,220" fill="none" stroke="${t.accent2}" stroke-width="8" stroke-linecap="round"/>
  </g>

  <!-- 2. Earcups -->
  <g filter="url(#cleanShadow)">
    <g transform="translate(80, 340)">
      <rect x="0" y="0" width="110" height="280" rx="55" fill="url(#earcupBright)" stroke="#CBD5E1" stroke-width="4"/>
      <circle cx="55" cy="140" r="32" fill="#FFFFFF" stroke="${t.accent2}" stroke-width="6" filter="url(#neonPop)"/>
      <circle cx="55" cy="140" r="16" fill="${t.accent2}"/>
    </g>
    <g transform="translate(834, 340)">
      <rect x="0" y="0" width="110" height="280" rx="55" fill="url(#earcupBright)" stroke="#CBD5E1" stroke-width="4"/>
      <circle cx="55" cy="140" r="32" fill="#FFFFFF" stroke="${t.accent1}" stroke-width="6" filter="url(#neonPop)"/>
      <circle cx="55" cy="140" r="16" fill="${t.accent1}"/>
    </g>
  </g>

  <!-- 3. Helmet Body -->
  <g filter="url(#cleanShadow)">
    <path d="M 180,480 C 180,210 300,110 512,110 C 724,110 844,210 844,480 C 844,730 734,810 512,810 C 290,810 180,730 180,480 Z" 
          fill="url(#ceramicShell)" stroke="#CBD5E1" stroke-width="5"/>
    <path d="M 230,620 L 270,660" stroke="${t.accent2}" stroke-width="8" stroke-linecap="round"/>
    <path d="M 794,620 L 754,660" stroke="${t.accent1}" stroke-width="8" stroke-linecap="round"/>
    <path d="M 230,340 C 340,240 684,240 794,340 C 700,280 324,280 230,340 Z" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="3"/>
    <path d="M 270,300 C 370,240 654,240 754,300" fill="none" stroke="${t.accent1}" stroke-width="7" stroke-linecap="round"/>
  </g>

  <!-- 4. Visor -->
  <g filter="url(#cleanShadow)">
    <path d="M 220,460 C 220,300 320,230 512,230 C 704,230 804,300 804,460 C 804,640 690,720 512,720 C 334,720 220,640 220,460 Z" 
          fill="url(#visorTheme)" stroke="${t.visorStroke}" stroke-width="5"/>
    <path d="M 220,460 C 220,300 320,230 512,230 C 704,230 804,300 804,460 C 804,640 690,720 512,720 C 334,720 220,640 220,460 Z" 
          fill="url(#visorInner)"/>
    <path d="M 226,450 C 226,304 322,234 512,234 C 702,234 798,304 798,450 C 690,470 334,470 226,450 Z" 
          fill="url(#glassSheen)"/>
  </g>

  <!-- 5. Cheerful Face -->
  <g filter="url(#neonPop)">
    <path d="M 370,480 C 420,580 604,580 654,480" fill="none" stroke="#FFFFFF" stroke-width="22" stroke-linecap="round"/>
    <path d="M 512,550 L 512,410" fill="none" stroke="#FFFFFF" stroke-width="20" stroke-linecap="round"/>
    <circle cx="370" cy="480" r="44" fill="#FFFFFF" stroke="${t.eyeOuter}" stroke-width="6"/>
    <circle cx="370" cy="480" r="30" fill="url(#eyeGlow)"/>
    <circle cx="358" cy="468" r="9" fill="#FFFFFF"/>
    <circle cx="380" cy="490" r="4" fill="#FFFFFF"/>
    <circle cx="654" cy="480" r="44" fill="#FFFFFF" stroke="${t.eyeOuter}" stroke-width="6"/>
    <circle cx="654" cy="480" r="30" fill="url(#eyeGlow)"/>
    <circle cx="642" cy="468" r="9" fill="#FFFFFF"/>
    <circle cx="664" cy="490" r="4" fill="#FFFFFF"/>
    <circle cx="512" cy="410" r="32" fill="#FFFFFF" stroke="${t.eyeOuter}" stroke-width="5"/>
    <circle cx="512" cy="410" r="20" fill="${t.accent1}"/>
    <circle cx="506" cy="404" r="6" fill="#FFFFFF"/>
    <ellipse cx="295" cy="530" rx="28" ry="14" fill="${t.blush}" opacity="0.55" transform="rotate(-10, 295, 530)"/>
    <ellipse cx="729" cy="530" rx="28" ry="14" fill="${t.blush}" opacity="0.55" transform="rotate(10, 729, 530)"/>
  </g>

  <!-- 6. Mic -->
  <g filter="url(#cleanShadow)">
    <path d="M 135,560 C 135,740 270,800 370,800" fill="none" stroke="#CBD5E1" stroke-width="16" stroke-linecap="round"/>
    <rect x="360" y="780" width="60" height="42" rx="14" fill="#FFFFFF" stroke="${t.accent2}" stroke-width="4"/>
    <circle cx="390" cy="801" r="8" fill="${t.accent2}" filter="url(#neonPop)"/>
  </g>
</svg>`;
}

console.log('Generating Soft Orange theme variations...');
for (const theme of softOrangeThemes) {
  const svg = buildSvg(theme);
  const svgPath = join(outDir, `${theme.id}.svg`);
  const pngPath = join(outDir, `${theme.id}.png`);
  writeFileSync(svgPath, svg, 'utf-8');
  await sharp(Buffer.from(svg), { density: 300 })
    .resize(512, 512)
    .png()
    .toFile(pngPath);
  console.log(`✓ Generated ${theme.id}`);
}

// Generate HTML preview gallery
const html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <title>GitPilot Mascot — Bộ Sưu Tập Cam Nhẹ (Soft Orange)</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0F172A; color: #F8FAFC; padding: 40px 20px; text-align: center; }
    h1 { font-size: 28px; margin-bottom: 8px; color: #FB923C; }
    p { color: #94A3B8; margin-bottom: 40px; font-size: 16px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 30px; max-width: 1200px; margin: 0 auto; }
    .card { background: #1E293B; border-radius: 20px; padding: 24px; border: 1px solid #334155; box-shadow: 0 10px 25px rgba(0,0,0,0.3); transition: transform 0.2s, border-color 0.2s; }
    .card:hover { transform: translateY(-5px); border-color: #FB923C; }
    .img-box { width: 220px; height: 220px; margin: 0 auto 20px; display: flex; align-items: center; justify-content: center; background: radial-gradient(circle, rgba(255,255,255,0.06) 0%, transparent 70%); border-radius: 16px; }
    .img-box img { max-width: 100%; max-height: 100%; filter: drop-shadow(0 10px 15px rgba(0,0,0,0.4)); }
    .title { font-size: 18px; font-weight: bold; margin-bottom: 8px; color: #F1F5F9; }
    .desc { font-size: 14px; color: #94A3B8; line-height: 1.5; }
  </style>
</head>
<body>
  <h1>🍑 GitPilot Mascot — Bảng Chọn Tone Cam Nhẹ (Soft Orange)</h1>
  <p>Các phiên bản cam pastel, cam đào và san hô sữa dịu mát, thanh thoát:</p>
  <div class="grid">
    ${softOrangeThemes.map(t => `
      <div class="card">
        <div class="img-box">
          <img src="${t.id}.png" alt="${t.name}">
        </div>
        <div class="title">${t.name}</div>
        <div class="desc">${t.desc}</div>
      </div>
    `).join('')}
  </div>
</body>
</html>`;

writeFileSync(join(outDir, 'index.html'), html, 'utf-8');
console.log('✓ HTML gallery updated at dist-previews/index.html');

// Apply Theme 1 (Peach Velvet) as the default icon.svg for now
writeFileSync(join(rootDir, 'icon.svg'), buildSvg(softOrangeThemes[0]), 'utf-8');
