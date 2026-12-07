'use strict';
// XR SensLab - Electron ana süreç.
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

// Ekran ölçeklendirmesi (%125, %150) mouse hareketini ve çizimi bozmasın:
// her şey fiziksel piksel üzerinden çalışsın.
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('high-dpi-support', '1');
// Laptoplarda (Optimus) harici GPU'yu iste.
app.commandLine.appendSwitch('force_high_performance_gpu');
// Arka plandayken zamanlayıcılar yavaşlamasın (test süresi doğru ölçülsün).
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
// NOT: disable-frame-rate-limit / disable-gpu-vsync bilerek KULLANILMIYOR.
// Chromium'da saniyede binlerce kare üretip gerçek görüntüyü takılttığı ölçüldü
// (rAF ~7000/sn, kareler arası 148 ms takılma). Vsync ile çizim ekranın Hz'ine kilitli.

// Yalnızca geliştirici doğrulaması: ayrı veri klasörü (kullanıcının ayarlarına/geçmişine dokunmaz,
// tek-örnek kilidi de ayrı olur).
if (process.env.XR_DEBUG && process.env.XR_USER_DATA) app.setPath('userData', process.env.XR_USER_DATA);

let win = null;
// Yalnızca geliştirici doğrulaması: XR_HIDDEN=1 ile pencere hiç gösterilmez (offscreen çizim),
// kullanıcı başka bir şey (ör. oyun) oynarken arka planda test edilebilir.
const HIDDEN = !!(process.env.XR_DEBUG && process.env.XR_HIDDEN);

function createWindow() {
  win = new BrowserWindow({
    width: 1600,
    height: 900,
    minWidth: 1100,
    minHeight: 650,
    backgroundColor: '#07090d',
    title: 'XR SensLab',
    autoHideMenuBar: true,
    show: false,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
      offscreen: HIDDEN,
    },
  });
  win.setMenu(null);
  if (HIDDEN) win.webContents.setFrameRate(60);
  win.once('ready-to-show', () => {
    if (HIDDEN) return;
    win.maximize();
    win.show();
  });
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  if (process.env.XR_DEBUG) attachDebug(win);

  // Dış linkler tarayıcıda açılsın, uygulama içinde değil.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    e.preventDefault(); // tek sayfalık uygulama: sürükle-bırak dahil her gezinmeyi engelle
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
  });
  // F11 tam ekran, F12 geliştirici araçları kapalı (yanlışlıkla açılmasın)
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      e.preventDefault();
    }
  });
}

/**
 * Geliştirici doğrulama modu (XR_DEBUG=1): renderer konsolunu stdout'a basar,
 * XR_DEBUG_SCRIPT verilmişse adımları (js çalıştır, bekle, ekran görüntüsü al) uygular.
 */
function attachDebug(w) {
  w.webContents.on('console-message', (e) => {
    console.log('[renderer]', e.message);
  });
  w.webContents.on('render-process-gone', (_e, d) => console.log('[renderer-gone]', d.reason));
  app.on('child-process-gone', (_e, d) => console.log('[child-gone]', d.type, d.reason));
  setTimeout(() => {
    console.log('[gpu-status]', JSON.stringify(app.getGPUFeatureStatus()));
    app.getGPUInfo('basic').then((i) => console.log('[gpu-info]', JSON.stringify(i.gpuDevice))).catch(() => {});
  }, 2000);
  const scriptPath = process.env.XR_DEBUG_SCRIPT;
  if (!scriptPath) return;
  w.webContents.once('did-finish-load', async () => {
    let steps = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(scriptPath, 'utf8').replace(/^﻿/, ''));
      steps = Array.isArray(parsed) ? parsed : [parsed];
    } catch (err) {
      console.log('[debug] script okunamadı:', err.message);
      return;
    }
    for (const st of steps) {
      try {
        if (st.wait) await new Promise((r) => setTimeout(r, st.wait));
        if (st.js) console.log('[debug-js]', JSON.stringify(await w.webContents.executeJavaScript(st.js, true)));
        if (st.shot) {
          const img = await w.webContents.capturePage();
          fs.writeFileSync(st.shot, img.toPNG());
          console.log('[debug] shot', st.shot);
        }
      } catch (err) {
        console.log('[debug] adım hatası:', err.message);
      }
    }
    if (process.env.XR_DEBUG_EXIT) app.exit(0);
  });
}

ipcMain.handle('app:toggleFullscreen', () => {
  if (!win) return false;
  win.setFullScreen(!win.isFullScreen());
  return win.isFullScreen();
});
ipcMain.handle('app:isFullscreen', () => (win ? win.isFullScreen() : false));
ipcMain.handle('app:relaunch', () => {
  app.relaunch({ execPath: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath });
  app.exit(0);
});
ipcMain.handle('app:quit', () => app.quit());
ipcMain.handle('app:version', () => app.getVersion());

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
}
