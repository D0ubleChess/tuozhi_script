'use strict';
// Prefer project dependencies; external paths are opt-in, never hard-coded.
const path = require('path');
const moduleId = process.env.PLAYWRIGHT_MODULE || 'playwright-core';
let runtime;
try { runtime = require(moduleId); }
catch (error) {
  throw new Error('Install development dependencies with npm ci, or set PLAYWRIGHT_MODULE to an existing playwright-core package. ' + error.message);
}
const launchOptions = () => {
  if (process.env.CHROMIUM_PATH) return { executablePath: path.resolve(process.env.CHROMIUM_PATH) };
  if (process.env.PLAYWRIGHT_CHANNEL) return { channel: process.env.PLAYWRIGHT_CHANNEL };
  return {};
};
module.exports = { chromium: runtime.chromium, launchOptions };
