// The only bridge between the page and the app. The page can call the hub and receive its events.
import { contextBridge, ipcRenderer } from 'electron';

const listen = (channel: string) => (fn: (value: unknown) => void): void => {
  ipcRenderer.on(channel, (_e, value) => fn(value));
};

contextBridge.exposeInMainWorld('commander', {
  call: (method: string, params: unknown) => ipcRenderer.invoke('call', method, params),
  open: (url: string) => ipcRenderer.invoke('open', url),
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  onEvent: listen('event'),
  onAction: listen('action'),
  onHub: listen('hub'),
});
