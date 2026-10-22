'use strict';
// Test-only source instrumentation. This hook must never be added to the installed .user.js.
function instrument(source) {
  const marker = '\n})();';
  const index = source.lastIndexOf(marker);
  if (index < 0) throw new Error('Userscript instrumentation marker missing');
  return source.slice(0, index) + `
    W.__testTzh = {
      cfg: CFG, setActive, findNextNode, realPlayedSec,
      synthMouseTrajectory, fixMouseLogBody, relBounds,
      isNodeComplete, maybeSkipCompleted, courseIdOf, currentStudyState, detectLocked,
      forceResume, xcRoot, xcIconNames, parseClickPoints, normalizeCaptcha,
      diag: collectDiag, logs: () => LOGS.slice(), copyLogs,
      fetchProgress, showProgress, progressCache: () => progressCache,
      loginTick, loginSubmitTick, handleImageCaptcha,
      samples: () => sampleBuffer.slice(), sampleEndpoint, captureSample,
      markSampleWrong, exportSamples, clearSamples,
      probeLocalOcr, ocrHealthUrl, healthState: () => localOcrHealth,
      cancel: () => invalidatePending('test cancellation'),
      uiRoot: () => ui && ui.root,
      state: publicState
    };
` + source.slice(index);
}
module.exports = { instrument };
