// API credentials belong to the BMZ server, not extractors, workers or browsers.
export function childEnvironment(...sources) {
  const env = Object.assign({}, ...sources);
  for (const key of Object.keys(env)) if (key.toUpperCase() === "APIFY_API_TOKEN") delete env[key];
  return env;
}
