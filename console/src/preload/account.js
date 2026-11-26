/**
 * 账号页 preload。只暴露驱动真正需要的东西，别的什么都不给。
 *
 * 注意这里不做任何权限判断 —— 权限判断全在主进程（net-policy.js 与 IPC 处理器），
 * 因为 preload 跑在渲染进程一侧，它自己的校验是可以被绕过的。
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__cphHost', {
    /** 驱动 → 控制台的事件上报。 */
    emit(payload) {
        if (!payload || typeof payload !== 'object') return;
        ipcRenderer.send('account:emit', payload);
    },
    /** 引擎的 GM_setValue 落地到该账号的配置。 */
    store: {
        set(key, value) {
            if (typeof key !== 'string' || !key) return;
            ipcRenderer.send('account:store-set', { key, value });
        }
    },
    /**
     * GM_xmlhttpRequest 的落地：实际请求由主进程发，出站策略也在主进程。
     *
     * 主进程用 { ok, reason } 而不是 reject 来回报失败 —— ipcRenderer.invoke 的
     * reject 只保留 message，自定义字段（超时标记）会被序列化掉。
     * 这里再翻译成引擎期望的 Error 形状，把 timeoutFlag 补回去。
     */
    httpRequest(req) {
        if (!req || typeof req !== 'object' || typeof req.url !== 'string') {
            return Promise.reject(Object.assign(new Error('bad-request'), {}));
        }
        return ipcRenderer.invoke('account:http-request', {
            method: String(req.method || 'GET').toUpperCase(),
            url: req.url,
            headers: req.headers && typeof req.headers === 'object' ? req.headers : {},
            data: typeof req.data === 'string' ? req.data : undefined,
            timeout: Number(req.timeout) || 30000
        }).then(r => {
            if (r && r.ok) return { status: r.status, body: r.body };
            const err = new Error((r && r.reason) || 'request-failed');
            if (r && r.reason === 'timeout') err.timeoutFlag = true;
            throw err;
        });
    }
});
