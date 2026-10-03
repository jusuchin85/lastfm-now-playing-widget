import { fileURLToPath } from "node:url";
import express from "express";
import { applyResponseHeaders } from "../src/http/headers.js";

try {
  process.loadEnvFile(fileURLToPath(new URL("../.env.local", import.meta.url)));
  process.env.NODE_ENV ??= "development";
  const { default: app } = await import("../src/index.js");
  const local = express();
  local.disable("x-powered-by");
  local.use((_request, response, next) => {
    applyResponseHeaders(response);
    next();
  });
  local.use(
    express.static(fileURLToPath(new URL("../public/", import.meta.url)), {
      index: false,
      dotfiles: "deny",
      redirect: false,
      etag: false,
      lastModified: false,
    }),
  );
  local.use(app);
  const server = local.listen(3000, "127.0.0.1", () => {
    console.info("Local widget server: http://127.0.0.1:3000");
  });
  server.on("error", () => {
    console.error('{"event":"DEV_LISTEN_FAILED"}');
    process.exitCode = 1;
  });
} catch {
  console.error(
    '{"event":"DEV_START_FAILED","message":"Check .env.local and the required configuration."}',
  );
  process.exitCode = 1;
}
