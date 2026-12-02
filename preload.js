'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studio', {
  list: () => ipcRenderer.invoke('studio:list'),
  get: (id) => ipcRenderer.invoke('studio:get', id),
  importExcel: () => ipcRenderer.invoke('studio:import'),
  addJob: (j) => ipcRenderer.invoke('studio:addJob', j),
  setSettings: (s) => ipcRenderer.invoke('studio:setSettings', s),
  openFolder: (id) => ipcRenderer.invoke('studio:openFolder', id),
  openLink: (url) => ipcRenderer.invoke('studio:openLink', url),
  onChanged: (cb) => ipcRenderer.on('studio:changed', () => cb()),
  accounts: () => ipcRenderer.invoke('studio:accounts'),
  loginVeo3: () => ipcRenderer.invoke('studio:loginVeo3'),
  loginGpt: () => ipcRenderer.invoke('studio:loginGpt'),
  loginDrive: () => ipcRenderer.invoke('studio:loginDrive'),
  checkDrive: () => ipcRenderer.invoke('studio:checkDrive'),
  postStatus: (opts) => ipcRenderer.invoke('post:status', opts),
  postVerify: () => ipcRenderer.invoke('post:verify'),
  postEnsureDemucs: () => ipcRenderer.invoke('post:ensureDemucs'),
  postPickVoice: () => ipcRenderer.invoke('post:pickVoice'),
  postRun: (jobId) => ipcRenderer.invoke('post:run', jobId),
  logoList: () => ipcRenderer.invoke('logo:list'),
  logoSelect: (name) => ipcRenderer.invoke('logo:select', name),
  logoAdd: () => ipcRenderer.invoke('logo:add'),
  logoOpenDir: () => ipcRenderer.invoke('logo:openDir'),
  onPostProgress: (cb) => ipcRenderer.on('post:progress', (_e, m) => cb(m)),
  onLog: (cb) => ipcRenderer.on('studio:log', (_e, m) => cb(m)),
});
