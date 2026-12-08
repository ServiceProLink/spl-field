// Adds the Firebase config for Android push at build time. EAS supplies GOOGLE_SERVICES_JSON as a file path (project file variable);
// local builds without it simply have no Android push. The Firebase file is not committed.
module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
  },
});
