import http from "node:http";

export const FAKE_CLOUD_PORT = 18431;
export const FAKE_CLOUD_URL = `http://127.0.0.1:${FAKE_CLOUD_PORT}`;

const THERMAL = { id: "@jane/thermal-view" };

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
