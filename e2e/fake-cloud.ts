import http from "node:http";

export const FAKE_CLOUD_PORT = 18431;
export const FAKE_CLOUD_URL = `http://127.0.0.1:${FAKE_CLOUD_PORT}`;

const THERMAL = {
  id: "@jane/thermal-view",
  package: "ext-jane.thermal-view",
  version: "1.0.0",
  name: "Thermal view",
  author: "Jane Doe",
  summary: "Shows a heat picture on a web page.",
  category: "Cameras",
  permissions: ["Use the cameras"],
  packages: [],
  official: false,
  sha256: "b".repeat(64),
  size: 2_100_000,
};

export const startFakeStore = (): Promise<http.Server> =>
  new Promise((resolve) => {
    const server = http
      .createServer((req, res) => {
        const { pathname, searchParams } = new URL(
          req.url ?? "/",
          FAKE_CLOUD_URL,
        );
        const known = pathname === "/v1/extensions/catalog";
        const query = searchParams.get("q") ?? "";
        const extensions = ["", "thremal"].includes(query) ? [THERMAL] : [];
        res
          .writeHead(known ? 200 : 404)
          .end(known ? JSON.stringify({ extensions }) : "");
      })
      .listen(FAKE_CLOUD_PORT, "127.0.0.1", () => resolve(server));
  });
