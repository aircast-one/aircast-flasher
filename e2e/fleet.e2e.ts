import http from "node:http";
import type { AddressInfo } from "node:net";

import { $, browser, expect } from "@wdio/globals";

import { FAKE_CLOUD_PORT } from "./fake-cloud";

const ATTACH_TIMEOUT = 30_000;
const UPDATE_TIMEOUT = 30_000;

type TauriGlobal = {
  core: {
    invoke: (cmd: string, args: Record<string, unknown>) => Promise<unknown>;
  };
};

async function attachToAppWindow() {
  await browser.waitUntil(
    async () => {
      const handles = await browser.getWindowHandles();
      for (const handle of handles) {
        await browser.switchToWindow(handle);
        const hasApp = await browser
          .execute(() => Boolean(document.getElementById("root")))
          .catch(() => false);
        if (hasApp) return true;
      }
      return false;
    },
    { timeout: ATTACH_TIMEOUT, timeoutMsg: "no window held the app" },
  );
}

const invokeFromApp = (command: string, args: Record<string, unknown>) =>
  browser.executeAsync<string, [string, Record<string, unknown>]>(
    (cmd, cmdArgs, done) => {
      const tauri = (window as { __TAURI__?: TauriGlobal }).__TAURI__;
      if (!tauri) return done("no-global-tauri");
      tauri.core.invoke(cmd, cmdArgs).then(
        (v) => done(JSON.stringify(v)),
        (e) => done(`invoke failed: ${String(e)}`),
      );
    },
    command,
    args,
  );

interface FakeDrone {
  address: string;
  installs: () => number;
  close: () => void;
}

async function fakeDrone(refusal: string | null): Promise<FakeDrone> {
  const state = { installs: 0, polls: 0 };
  const software = () =>
    state.installs === 0
      ? { version: "v0.4.6", candidate: "v0.4.7", channel: "testing", available: true }
      : state.polls++ === 0
        ? { version: "v0.4.6", candidate: "v0.4.7", channel: "testing", available: true, phase: "installing" }
        : { version: "v0.4.7", candidate: "v0.4.7", channel: "testing", available: false, phase: "done" };
  const server = http.createServer((req, res) => {
    const route = `${req.method} ${req.url}`;
    if (route === "GET /healthz") {
      res.writeHead(200);
      return res.end("ok");
    }
    if (route === "GET /api/v1/update") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify(software()));
    }
    if (route === "POST /api/v1/update" && refusal !== null) {
      res.writeHead(409, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: refusal }));
    }
    if (route === "POST /api/v1/update") {
      state.installs += 1;
      res.writeHead(202, { "content-type": "application/json" });
      return res.end(JSON.stringify({ status: "updating" }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    address: `127.0.0.1:${port}`,
    installs: () => state.installs,
    close: () => server.close(),
  };
}

const report = (armed: boolean) => ({
  version: "v0.4.6",
  board: "rpi4",
  link: { uplink: "wifi" },
  vehicle: { armed, mode: "LOITER" },
  at: new Date().toISOString(),
  online: true,
});

async function fakeCloud(devices: () => unknown[]): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const json = (body: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/v1/oauth2/user/sessions/poll/e2e") {
      return json({ session_token: "session-e2e", user: { email: "pilot@example.com" } });
    }
    if (req.headers.authorization !== "Bearer session-e2e") {
      res.writeHead(401);
      return res.end();
    }
    if (req.url === "/v1/user/devices") return json(devices());
    if (req.url === "/v1/me/tang/keysets") return json([]);
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => {
    server.listen(FAKE_CLOUD_PORT, "127.0.0.1", resolve);
  });
  return server;
}

const row = (name: string) => $(`[data-device="${name}"]`);

describe("fleet list", () => {
  const drones: FakeDrone[] = [];
  const servers: http.Server[] = [];

  before(async () => {
    const [idle, armed, refusing] = await Promise.all([
      fakeDrone(null),
      fakeDrone(null),
      fakeDrone("Disarm the vehicle before updating"),
    ]);
    drones.push(idle, armed, refusing);
    const cloud = await fakeCloud(() => [
      { id: "1", name: "e2e-idle", org_name: "Recon", addresses: [idle.address], status: report(false) },
      { id: "2", name: "e2e-armed", org_name: "Recon", addresses: [armed.address], status: report(true) },
      { id: "3", name: "e2e-refusing", org_name: "Recon", addresses: [refusing.address] },
      { id: "4", name: "e2e-away", org_name: "Recon", addresses: ["127.0.0.1:1"], status: report(false) },
      { id: "5", name: "e2e-shelved", org_name: "Recon" },
    ]);
    servers.push(cloud);

    await attachToAppWindow();
    expect(await invokeFromApp("cloud_sign_in_poll", { token: "e2e" })).toBe(
      JSON.stringify({ status: "signedIn", email: "pilot@example.com" }),
    );
    await browser.refresh();
    await attachToAppWindow();
    await $('nav[aria-label="Fleet"]').$("button*=Devices").click();
    await row("e2e-idle").waitForExist({ timeout: ATTACH_TIMEOUT });
  });

  after(async () => {
    await invokeFromApp("cloud_sign_out", {});
    await browser.refresh();
    await attachToAppWindow();
    drones.forEach((drone) => drone.close());
    servers.forEach((server) => server.close());
  });

  it("lists a cloud drone this computer can reach with the version and channel it runs", async () => {
    await expect(row("e2e-idle").$("[data-version]")).toHaveText(
      "v0.4.6 · testing",
    );
    await expect(row("e2e-idle").$("button*=Open")).toBeExisting();
    await expect($("#cloud-drones-sign-in")).not.toBeExisting();
  });

  it("lists the cloud drones it cannot reach by what the cloud last heard", async () => {
    await expect(row("e2e-away")).toHaveText(
      expect.stringContaining("Online in Aircast Cloud · not reachable from this computer"),
    );
    await expect(row("e2e-away").$("[data-version]")).toHaveText("v0.4.6");
    await expect(row("e2e-shelved")).toHaveText(
      expect.stringContaining("Offline · never reported to Aircast Cloud"),
    );
    await expect(row("e2e-away").$("button*=Open")).not.toBeExisting();
  });

  it("will not offer an update to a drone that is armed", async () => {
    await expect(row("e2e-armed")).toHaveText(
      expect.stringContaining("Armed — update after landing"),
    );
    await expect(row("e2e-armed").$("button*=Update to")).not.toBeExisting();
    await expect(row("e2e-armed").$('input[type="checkbox"]')).not.toBeExisting();
  });

  it("offers the waiting updates together, each drone ticked", async () => {
    await expect($("#update-bar")).toBeExisting();
    await expect(
      row("e2e-idle").$('input[aria-label="Include e2e-idle in the update"]'),
    ).toBeSelected();
  });

  it("says in the drone's own words why an update did not start", async () => {
    await row("e2e-refusing").$("button*=Update to v0.4.7").click();
    await expect(row("e2e-refusing").$("[data-software-trouble]")).toHaveText(
      "Disarm the vehicle before updating",
    );
    expect(drones[2].installs()).toBe(0);
  });

  it("updates one drone and follows it to the new version", async () => {
    await row("e2e-idle").$("button*=Update to v0.4.7").click();
    await browser.waitUntil(
      async () =>
        (await row("e2e-idle").$("[data-version]").getText()) ===
        "v0.4.7 · testing",
      { timeout: UPDATE_TIMEOUT, timeoutMsg: "the row never showed the new version" },
    );
    expect(drones[0].installs()).toBe(1);
    expect(drones[1].installs()).toBe(0);
    await expect(row("e2e-idle").$("button*=Update to")).not.toBeExisting();
  });
});
