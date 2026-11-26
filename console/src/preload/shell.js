/** shell 页 preload：只暴露控制台自用的几个通道。 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('consoleAPI', {
    /** 内容区矩形上报。主进程据此摆放账号视图，布局常量只存在于 CSS。 */
    reportContentRect(rect) {
        if (!rect) return;
        ipcRenderer.send('shell:content-rect', {
            x: rect.x, y: rect.y, width: rect.width, height: rect.height
        });
    },
    getAccounts() { return ipcRenderer.invoke('shell:get-accounts'); },
    getPlugins() { return ipcRenderer.invoke('shell:get-plugins'); },
    getLayout() { return ipcRenderer.invoke('shell:get-layout'); },
    selectAccount(id) { ipcRenderer.send('shell:select-account', String(id)); },
    showDashboard() { ipcRenderer.send('shell:dashboard'); },

    onAccounts(cb) {
        const h = (_e, payload) => cb(payload);
        ipcRenderer.on('shell:accounts', h);
        return () => ipcRenderer.removeListener('shell:accounts', h);
    },
    onEvent(cb) {
        const h = (_e, payload) => cb(payload);
        ipcRenderer.on('shell:event', h);
        return () => ipcRenderer.removeListener('shell:event', h);
    },
    onLayout(cb) {
        const h = (_e, payload) => cb(payload);
        ipcRenderer.on('shell:layout', h);
        return () => ipcRenderer.removeListener('shell:layout', h);
    }
});
