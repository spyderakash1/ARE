const { app, BrowserWindow, dialog, ipcMain } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");

const isDevelopment = !app.isPackaged;
const projectRoot = path.resolve(__dirname, "..", "..");
const daemonPath = path.join(projectRoot, "packages", "daemon", "src", "server.mjs");
const engineRoot = path.join(projectRoot, "vendor", "rea");
const daemonPort = process.env.ARE_DAEMON_PORT ?? "43119";

let daemon;
let window;

async function daemonIsHealthy() {
  try {
    const response = await fetch(`http://127.0.0.1:${daemonPort}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

function spawnDaemon() {
  daemon = spawn(process.execPath, [daemonPath], {
    cwd: projectRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      ARE_ENGINE_ROOT: engineRoot,
      ARE_DAEMON_PORT: daemonPort,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  daemon.stdout.on("data", (data) => console.log(`[daemon] ${data}`));
  daemon.stderr.on("data", (data) => console.error(`[daemon] ${data}`));
  daemon.on("exit", (code) => {
    if (code !== 0 && !app.isQuitting) {
      console.error(`ARE daemon exited with code ${code}`);
    }
  });
}

async function ensureDaemon() {
  if (await daemonIsHealthy()) return;
  spawnDaemon();
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (await daemonIsHealthy()) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  throw new Error("ARE daemon did not become healthy");
}

function createWindow() {
  window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: "#090d14",
    title: "ARE - Advanced Reverse Engineering",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  if (isDevelopment) {
    window.loadURL("http://127.0.0.1:5173");
  } else {
    window.loadFile(path.join(__dirname, "dist", "index.html"));
  }

  window.on("closed", () => {
    window = undefined;
  });
}

ipcMain.handle("studio:select-file", async () => {
  const result = await dialog.showOpenDialog(window, {
    properties: ["openFile"],
    filters: [
      { name: "Analysis targets", extensions: ["apk", "bin", "exe", "dll", "js", "asar", "pcap", "json"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  return result.canceled ? undefined : result.filePaths[0];
});

ipcMain.handle("studio:select-directory", async () => {
  const result = await dialog.showOpenDialog(window, {
    properties: ["openDirectory"],
  });
  return result.canceled ? undefined : result.filePaths[0];
});

app.whenReady().then(async () => {
  await ensureDaemon();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => {
  app.isQuitting = true;
  daemon?.kill();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
