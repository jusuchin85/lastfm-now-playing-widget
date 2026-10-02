import { Socket } from "node:net";
import { beforeEach, vi } from "vitest";

const message = "Network access is disabled in unit tests. Use synthetic fixtures.";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error(message))),
  );
  vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
    throw new Error(message);
  });
});
