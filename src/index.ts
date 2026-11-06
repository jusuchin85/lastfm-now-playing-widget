import express from "express";
import { ConfigurationError, loadConfig } from "./config.js";
import { configureApp } from "./http/app.js";
import { reportDiagnostic } from "./service/runtime.js";
import { createRedisStore } from "./storage/redis.js";

const app = express();
try {
  const config = loadConfig();
  configureApp(app, { config, store: createRedisStore(config) });
} catch (error) {
  if (!(error instanceof ConfigurationError)) {
    throw error;
  }
  reportDiagnostic({ event: "CONFIGURATION_FAILED" });
  configureApp(app, null);
}

export default app;
