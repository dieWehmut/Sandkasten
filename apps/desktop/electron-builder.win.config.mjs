import config from './electron-builder.config.mjs';

// electron-builder reads npmRebuild from the top-level configuration.
export default { ...config, npmRebuild: false };
