const { app, BrowserWindow, ipcMain, desktopCapturer, session, Menu } = require('electron');
const path = require('path');
const { createLiveServer } = require('./server/server');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAppUserModelId('com.livestudio.app');

let mainWindow = null;
let liveServer = null;
let selectedSourceId = null;

const APP_ICON = app.isPackaged
  ? path.join(process.resourcesPath, 'app.asar.unpacked', 'assets', 'icon.ico')
  : path.join(__dirname, 'assets', 'icon.ico');

function createViewerWindow(url) {
  const viewerWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 640,
    minHeight: 420,
    backgroundColor: '#0b0f17',
    title: 'Live Studio 直播间',
    icon: APP_ICON,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  viewerWindow.setMenuBarVisibility(false);
  viewerWindow.loadURL(url);
  return viewerWindow;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: '#0b0f17',
    title: 'Live Studio 直播工作台',
    icon: APP_ICON,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        createViewerWindow(url);
      }
    } catch {}
    return { action: 'deny' };
  });
  mainWindow.loadURL(`http://127.0.0.1:${liveServer.port}/`);
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  liveServer = await createLiveServer({ startPort: 3000 });

  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    desktopCapturer
      .getSources({ types: ['screen', 'window'] })
      .then((sources) => {
        const source =
          sources.find((s) => s.id === selectedSourceId) ||
          sources.find((s) => s.id.startsWith('screen:')) ||
          sources[0];
        if (!source) {
          callback({});
          return;
        }
        const opts = { video: source };
        if (request.audioRequested && process.platform === 'win32') {
          opts.audio = 'loopback';
        }
        callback(opts);
      })
      .catch(() => callback({}));
  });

  ipcMain.handle('desktop:list-sources', async () => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: true,
    });
    return sources
      .filter((s) => s.name)
      .map((s) => ({
        id: s.id,
        name: s.name,
        thumbnail: s.thumbnail.toDataURL(),
        appIcon: s.appIcon ? s.appIcon.toDataURL() : null,
      }));
  });

  ipcMain.on('desktop:select-source', (_event, id) => {
    selectedSourceId = id;
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (liveServer) liveServer.close();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (liveServer) liveServer.close();
});
