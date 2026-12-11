import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';

export function findBrowserExecutable(): string | null {
  const envPath = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }

  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/msedge',
    '/snap/bin/chromium',
    '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',
    '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function toWindowsPath(filePath: string): string {
  if (/^[A-Za-z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\')) {
    return filePath;
  }

  try {
    const converted = execSync(`wslpath -w "${filePath.replace(/"/g, '\\"')}"`, {
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'ignore'],
    }).trim();
    if (converted) return converted;
  } catch {
    // ignore wslpath fallback failure
  }

  const mntMatch = filePath.match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
  if (mntMatch) {
    const drive = mntMatch[1].toUpperCase();
    const rest = mntMatch[2].replace(/\//g, '\\');
    return `${drive}:\\${rest}`;
  }

  const distro = process.env.WSL_DISTRO_NAME || 'Ubuntu';
  const winLinuxPath = filePath.replace(/\//g, '\\');
  return `\\\\wsl.localhost\\${distro}${winLinuxPath}`;
}

export function renderHtmlFileToPdf(
  htmlPath: string,
  pdfPath: string
): { generated: boolean; pdfPath?: string; browser?: string; reason?: string } {
  const browserExe = findBrowserExecutable();
  if (!browserExe) {
    return {
      generated: false,
      reason: 'Could not find Microsoft Edge or Google Chrome executable.',
    };
  }

  const pdfDir = path.dirname(pdfPath);
  if (!fs.existsSync(pdfDir)) {
    fs.mkdirSync(pdfDir, { recursive: true });
  }

  const isWindowsExe =
    browserExe.toLowerCase().endsWith('.exe') ||
    browserExe.startsWith('/mnt/') ||
    process.platform === 'win32';

  const inputTarget = isWindowsExe ? toWindowsPath(htmlPath) : htmlPath;
  const outputTarget = isWindowsExe ? toWindowsPath(pdfPath) : pdfPath;

  try {
    execFileSync(
      browserExe,
      [
        '--headless',
        '--no-sandbox',
        '--disable-gpu',
        '--no-pdf-header-footer',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-sync',
        '--disable-background-networking',
        '--log-level=3',
        `--print-to-pdf=${outputTarget}`,
        inputTarget,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    );

    if (!fs.existsSync(pdfPath)) {
      return {
        generated: false,
        browser: path.basename(browserExe),
        reason: `Browser exited without writing PDF at ${pdfPath}`,
      };
    }

    return {
      generated: true,
      pdfPath,
      browser: path.basename(browserExe),
    };
  } catch (err: any) {
    return {
      generated: false,
      browser: path.basename(browserExe),
      reason: err?.message || String(err),
    };
  }
}
