const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');

// ffmpeg-static fornece o binário embutido
const ffmpegPath = require('ffmpeg-static');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1140,
    height: 820,
    minWidth: 720,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#0b0e14',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile('index.html');
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---------- Detectar encoder de hardware disponível ----------
function testEncoder(encoder) {
  return new Promise(resolve => {
    const args = [
      '-f', 'lavfi', '-i', 'color=black:s=320x240:d=0.04',
      '-frames:v', '1',
      '-c:v', encoder,
      '-f', 'null', '-',
    ];
    const proc = spawn(ffmpegPath, args, { stdio: 'ignore' });
    proc.on('close', code => resolve(code === 0));
    proc.on('error', () => resolve(false));
  });
}

ipcMain.handle('detect-encoder', async () => {
  const isMac = process.platform === 'darwin';
  if (isMac && await testEncoder('h264_videotoolbox')) return 'h264_videotoolbox';
  if (await testEncoder('h264_nvenc')) return 'h264_nvenc';
  return 'libx264';
});

// ---------- Exportar vídeo ----------
ipcMain.handle('export-video', async (event, { imagePaths, fps, width, fitMode }) => {
  const W = width;
  const H = Math.round(W * 3 / 2);

  let encoder = 'libx264';
  const isMac = process.platform === 'darwin';
  if (isMac && await testEncoder('h264_videotoolbox')) encoder = 'h264_videotoolbox';
  else if (await testEncoder('h264_nvenc')) encoder = 'h264_nvenc';

  const encoderArgs = {
    h264_videotoolbox: ['-c:v', 'h264_videotoolbox', '-q:v', '50', '-profile:v', 'high'],
    h264_nvenc:        ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '22', '-profile:v', 'high'],
    libx264:           ['-c:v', 'libx264', '-crf', '18', '-preset', 'fast', '-profile:v', 'high'],
  }[encoder];

  const scaleFilter = fitMode === 'cover'
    ? `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`
    : `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'videofoto-'));
  const listFile = path.join(tmpDir, 'filelist.txt');
  const duration = 1 / fps;
  let listContent = 'ffconcat version 1.0\n';
  for (const p of imagePaths) {
    const escaped = p.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    listContent += `file '${escaped}'\nduration ${duration}\n`;
  }
  const lastEscaped = imagePaths[imagePaths.length - 1].replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  listContent += `file '${lastEscaped}'\n`;
  fs.writeFileSync(listFile, listContent);

  const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
    title: 'Salvar vídeo',
    defaultPath: path.join(os.homedir(), 'Desktop', `sequencia_${fps}fps.mp4`),
    filters: [{ name: 'Vídeo MP4', extensions: ['mp4'] }],
  });

  if (canceled || !filePath) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { canceled: true };
  }

  return new Promise(resolve => {
    const args = [
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-vf', scaleFilter,
      '-r', String(fps),
      '-vsync', 'cfr',
      ...encoderArgs,
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-y', filePath,
    ];

    const proc = spawn(ffmpegPath, args);
    let stderr = '';
    let lastFrame = 0;

    proc.stderr.on('data', data => {
      const chunk = data.toString();
      stderr += chunk;
      // Lê só o chunk atual — sem acumular contagens antigas de chamadas anteriores
      const m = chunk.match(/frame=\s*(\d+)/g);
      if (m) {
        const frame = parseInt(m[m.length - 1].replace(/\D/g, ''));
        if (frame > lastFrame) lastFrame = frame;
        const pct = Math.min(99, Math.round((lastFrame / imagePaths.length) * 100));
        event.sender.send('export-progress', { pct, frame: lastFrame, encoder });
      }
    });

    proc.on('close', code => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (code === 0) {
        resolve({ success: true, filePath, encoder });
        shell.showItemInFolder(filePath);
      } else {
        resolve({ success: false, error: stderr.slice(-800) });
      }
    });

    proc.on('error', err => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      resolve({ success: false, error: err.message });
    });
  });
});
