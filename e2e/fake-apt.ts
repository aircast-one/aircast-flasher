import http from "node:http";

export const FAKE_APT_PORT = 18432;
export const FAKE_APT_URL = `http://127.0.0.1:${FAKE_APT_PORT}`;

const deb = (fields: Record<string, string>) =>
  Object.entries({
    Architecture: "arm64",
    Filename: `pool/${fields.Package}.deb`,
    SHA256: "a".repeat(64),
    ...fields,
  })
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n");

const extension = (
  id: string,
  size: string,
  depends: string,
  manifest: {
    name: string;
    summary: string;
    icon?: string;
    author?: string;
    permissions?: string[];
    setup?: object[];
    tunnel?: object;
  },
) =>
  deb({
    Package: id,
    Version: "1.0.0",
    Size: size,
    Depends: depends,
    "Aircast-Manifest": JSON.stringify({ author: "Aircast", ...manifest }),
    "Aircast-Store": "yes",
  });

const INDEX = [
  deb({
    Package: "aircastd",
    Version: "1.9.0",
    Size: "12000000",
    Provides: "aircast-card-extensions",
  }),
  extension("aircast-detect", "9400000", "aircastd, python3-opencv", {
    name: "Object detection",
    summary: "Finds people and vehicles in the video.",
  }),
  extension("aircast-flightlog", "3200000", "aircastd", {
    name: "Flight log",
    summary: "Records every flight on the drone.",
    icon: "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><circle cx='12' cy='12' r='9'/></svg>",
  }),
  extension("aircast-groundstation", "21000000", "aircastd", {
    name: "Ground station",
    summary: "Fly from a browser, with nothing to install on your computer.",
  }),
  extension("aircast-modem", "4100000", "aircastd", {
    name: "4G modem",
    summary: "Signal, SIM and APN settings for a cellular modem.",
    setup: [
      { name: "apn", label: "APN", placeholder: "internet", required: true },
      {
        name: "metered",
        label: "Data usage",
        type: "select",
        value: "auto",
        options: [
          { value: "auto", label: "Automatic" },
          { value: "yes", label: "Metered" },
        ],
      },
      { name: "pin", label: "SIM PIN", type: "password" },
    ],
  }),
  extension("aircast-starlink", "5400000", "aircastd", {
    name: "Starlink",
    summary: "Outages, obstructions and speed of the dish.",
  }),
  extension("aircast-tailscale", "3300000", "aircastd, tailscale", {
    name: "Tailscale",
    summary: "Open this drone from anywhere, over your own private network.",
    setup: [
      {
        name: "authKey",
        label: "Access key",
        type: "password",
        placeholder: "tskey-auth-…",
      },
      { name: "controlServer", label: "Your own server" },
    ],
    tunnel: { interface: "tailscale0" },
  }),
  extension("aircast-netbird", "2900000", "aircastd", {
    name: "NetBird",
    summary: "Open this drone from anywhere, over your own NetBird network.",
    setup: [{ name: "setupKey", label: "Setup key", type: "password" }],
    tunnel: { interface: "wt0" },
  }),
  extension("ext-jane.thermal-view", "2100000", "aircastd", {
    name: "Thermal view",
    summary: "Shows a heat picture on a web page.",
    author: "Jane Doe",
    permissions: ["Use the cameras"],
  }),
  deb({ Package: "tailscale", Version: "1.106.6", Size: "37900000" }),
].join("\n\n");

const INDEX_32_BIT = deb({
  Package: "aircastd",
  Architecture: "armhf",
  Version: "1.9.0",
  Size: "12000000",
  Provides: "aircast-card-extensions",
});

const REAL_DOWNLOADS = "https://downloads.aircast.one";

async function releases(path: string): Promise<string> {
  const source = ["/openstick-uz801/", "/bananapim2zero/"].some((board) =>
    path.startsWith(board),
  )
    ? "/rock-5b/releases.json"
    : path;
  const catalog = await (await fetch(`${REAL_DOWNLOADS}${source}`)).json();
  const [newest] = catalog.releases;
  const withExtensions = (id: string) => ({
    ...newest,
    version: "v1.1.0",
    image: { ...newest.image, filename: `aircast-${id}-v1.1.0.img.xz` },
  });
  if (path.startsWith("/bananapim2zero/")) {
    return JSON.stringify({
      ...catalog,
      releases: [withExtensions("bananapim2zero")],
    });
  }
  return JSON.stringify(
    path.startsWith("/lite/")
      ? {
          ...catalog,
          releases: [withExtensions("lite-arm64"), ...catalog.releases],
        }
      : catalog,
  );
}

export const startFakeApt = (): http.Server =>
  http
    .createServer((req, res) => {
      if (req.url?.endsWith("/releases.json")) {
        releases(req.url).then(
          (body) => res.writeHead(200).end(body),
          () => res.writeHead(502).end(),
        );
        return;
      }
      const known = req.url?.endsWith("/Packages") ?? false;
      const index = req.url?.includes("/binary-armhf/") ? INDEX_32_BIT : INDEX;
      res.writeHead(known ? 200 : 404).end(known ? index : "");
    })
    .listen(FAKE_APT_PORT, "127.0.0.1");
