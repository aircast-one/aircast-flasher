import fs from "node:fs";
import net, { type AddressInfo } from "node:net";
import path from "node:path";

import { browser, $, $$, expect } from "@wdio/globals";

import { FAKE_CLOUD_URL, startFakeStore } from "./fake-cloud";
import { e2eConfigDir, settingsFile } from "./settings-file";

const HEADING_TIMEOUT = 30_000;
const CATALOG_TIMEOUT = 60_000;

async function heading(): Promise<string> {
  return $("h1")
    .getText()
    .catch(() => "");
}

async function pageDiagnostics(): Promise<string> {
  const dump = await browser
    .execute(() => {
      const root = document.getElementById("root");
      return JSON.stringify({
        href: location.href,
        readyState: document.readyState,
        title: document.title,
        bodyChars: document.body ? document.body.innerHTML.length : -1,
        rootChars: root ? root.innerHTML.length : -1,
        scripts: Array.from(document.querySelectorAll("script")).map(
          (s) => (s as HTMLScriptElement).src || "inline",
        ),
        stylesheets: document.querySelectorAll("link[rel=stylesheet]").length,
        cryptoType: typeof crypto,
        getRandomValues: typeof crypto?.getRandomValues,
        isSecureContext: window.isSecureContext,
      });
    })
    .catch((e: unknown) => `execute failed: ${String(e)}`);

  const moduleError = await browser
    .executeAsync((done: (r: string) => void) => {
      const src = document
        .querySelector("script[type=module]")
        ?.getAttribute("src");
      if (!src) return done("no module script in the document");
      import(src)
        .then(() => done("module evaluated without throwing"))
        .catch((e: unknown) =>
          done(
            `module threw: ${String((e as Error)?.stack ?? (e as Error)?.message ?? e)}`,
          ),
        );
    })
    .catch((e: unknown) => `module probe failed: ${String(e)}`);

  return `page=${dump} ${moduleError}`;
}

const BACKUP_ID = "falcon-20261101120000";
const CARD_BACKUP_ID = "falcon-20261102120000";

function backupFile(id = BACKUP_ID): string {
  return path.join(e2eConfigDir(), "backups", `${id}.json`);
}

function seedBackup() {
  fs.mkdirSync(path.dirname(backupFile()), { recursive: true });
  fs.writeFileSync(
    backupFile(),
    JSON.stringify({
      format: 1,
      hostname: "falcon",
      created: "2026-11-01T12:00:00Z",
      files: [],
    }),
    { mode: 0o600 },
  );
}

const OWEL_BACKUP_ID = "owel-02-20261103120000";

function seedOtherDrone() {
  fs.mkdirSync(path.dirname(backupFile(OWEL_BACKUP_ID)), { recursive: true });
  fs.writeFileSync(
    backupFile(OWEL_BACKUP_ID),
    JSON.stringify({
      format: 1,
      hostname: "owel-02",
      created: "2026-11-03T12:00:00Z",
      files: [],
    }),
    { mode: 0o600 },
  );
}

const dronePicker = () => $('[aria-labelledby="restore-drone-label"]');

async function pickDrone(hostname: string) {
  await dronePicker().$(`label*=${hostname}`).click();
  await expect(dronePicker().$(`label*=${hostname}`).$('[role="radio"]')).toHaveAttribute(
    "aria-checked",
    "true",
  );
}

function seedCardBackup() {
  fs.mkdirSync(path.dirname(backupFile(CARD_BACKUP_ID)), { recursive: true });
  fs.writeFileSync(
    backupFile(CARD_BACKUP_ID),
    JSON.stringify({
      format: 1,
      hostname: "falcon",
      created: "2026-11-02T12:00:00Z",
      card: {
        fightMode: true,
        passwordLogin: true,
        encryption: {
          threshold: 1,
          tangUrls: [
            "http://127.0.0.1:1",
            `${FAKE_CLOUD_URL}/v1/tang/3f2a`,
          ],
        },
        controlServer: "",
        tailnetNode: true,
      },
      files: [],
    }),
    { mode: 0o600 },
  );
}

function savedSettings(): Record<string, unknown> {
  return fs.existsSync(settingsFile())
    ? JSON.parse(fs.readFileSync(settingsFile(), "utf8"))
    : {};
}

const savedKey = (provider: "tailscale" | "headscale"): string | undefined =>
  (savedSettings()[provider] as { key?: string } | undefined)?.key;

const HERON_BACKUP_ID = "heron-20261104120000";

function seedHeadscaleBackup() {
  fs.mkdirSync(path.dirname(backupFile(HERON_BACKUP_ID)), { recursive: true });
  fs.writeFileSync(
    backupFile(HERON_BACKUP_ID),
    JSON.stringify({
      format: 1,
      hostname: "heron",
      created: "2026-11-04T12:00:00Z",
      card: {
        fightMode: false,
        passwordLogin: false,
        encryption: null,
        controlServer: "https://hs.example.com",
        tailnetNode: false,
      },
      files: [],
    }),
    { mode: 0o600 },
  );
}

async function waitForHeading(text: string) {
  await browser
    .waitUntil(async () => (await heading()) === text, {
      timeout: HEADING_TIMEOUT,
    })
    .catch(async () => {
      throw new Error(
        `heading never became "${text}" (was "${await heading()}"). ${await pageDiagnostics()}`,
      );
    });
}

async function onNetworkStep() {
  if ((await heading()) === "Network") return;
  const back = $('nav[aria-label="Setup steps"]').$("button*=Network");
  if (await back.isEnabled()) {
    await back.click();
  } else {
    await browser.waitUntil(
      async () => {
        await $("button=Next").click();
        return (await heading()) === "Network";
      },
      {
        timeout: CATALOG_TIMEOUT,
        interval: 1000,
        timeoutMsg:
          "no OS image became selectable — is the release catalog reachable?",
      },
    );
  }
  await waitForHeading("Network");
}

const problems = () => $('[data-testid="step-problems"]');

async function expectBlocked(button: string, mentions: string) {
  const before = await heading();
  await $(`button=${button}`).click();
  await expect(problems()).toBeDisplayed();
  await expect(problems()).toHaveText(expect.stringContaining(mentions));
  expect(await heading()).toBe(before);
}

const STEPS_BEFORE_EXTENSIONS = [
  "Operating system",
  "Network",
  "Access",
  "Storage",
  "Write",
];

async function expectSteps(expected: string[]) {
  const labels = () =>
    $$('nav[aria-label="Setup steps"] button span:last-child').map((s) =>
      s.getText(),
    );
  await browser
    .waitUntil(async () => (await labels()).join() === expected.join())
    .catch(() => undefined);
  expect(await labels()).toEqual(expected);
}

async function useNewestRelease() {
  if ((await heading()) !== "Operating system") {
    await backToStep("Operating system");
  }
  await $('[aria-label="Aircast OS version"]').click();
  await $$('[role="option"]')[0].click();
}

const offered = () =>
  $$('button[aria-label^="Add "], button[aria-label^="Remove "]').map((b) =>
    b.getAttribute("aria-label"),
  );

async function saveShot(name: string) {
  const dir = process.env.FLASHER_E2E_SHOTS;
  if (!dir) return;
  await browser.execute(() =>
    document
      .getAnimations()
      .filter((animation) => animation instanceof CSSTransition)
      .forEach((animation) => animation.finish()),
  );
  await browser.saveScreenshot(path.join(dir, `${name}.png`));
}

async function backToStep(name: string) {
  await $('nav[aria-label="Setup steps"]').$(`button*=${name}`).click();
  await waitForHeading(name);
}

async function onAccessStep() {
  if ((await heading()) === "Access") return;
  await knownGoodNetworkState();
  await $("button=Next").click();
  await waitForHeading("Access");
}

async function nextToStorage() {
  await $("button=Next").click();
  await waitForHeading("Extensions");
  await $("button=Next").click();
  await waitForHeading("Storage");
}

async function knownGoodNetworkState() {
  await onNetworkStep();
  await openAdvanced("#network-advanced");
  await $("#hostname").setValue("falcon-01");
  await $("#ssid").setValue("test-net");
  await $("#password").clearValue();
}

async function showsApp(): Promise<boolean> {
  return browser
    .execute(() => Boolean(document.getElementById("root")))
    .catch(() => false);
}

async function attachToAppWindow() {
  await browser
    .waitUntil(
      async () => {
        const handles = await browser.getWindowHandles();
        for (const handle of handles) {
          await browser.switchToWindow(handle);
          if (await showsApp()) return true;
        }
        return false;
      },
      { timeout: HEADING_TIMEOUT },
    )
    .catch(async () => {
      throw new Error(`no window held the app. ${await pageDiagnostics()}`);
    });
}

async function toggleRestore() {
  await openAdvanced("#network-advanced");
  await $('[role="switch"][aria-label="Restore settings"]').click();
}

async function onExtensionsStep() {
  if ((await heading()) === "Extensions") return;
  await onAccessStep();
  await $("button=Next").click();
  await waitForHeading("Extensions");
}

async function openRemoteAccess() {
  await onExtensionsStep();
  const add = $('button[aria-label="Add Tailscale"]');
  const remove = $('button[aria-label="Remove Tailscale"]');
  await browser.waitUntil(
    async () => (await add.isExisting()) || (await remove.isExisting()),
  );
  if (await add.isExisting()) await add.click();
  await expect($("#auth-key")).toBeDisplayed();
}

async function removeRemoteAccess() {
  await onExtensionsStep();
  await $('button[aria-label="Remove Tailscale"]').click();
}

async function openAdvanced(id = "#access-advanced") {
  const advanced = $(id);
  if ((await advanced.getAttribute("open")) === null) {
    await advanced.$("summary").click();
  }
}

describe("flasher wizard", () => {
  const store = startFakeStore();

  before(async () => {
    await store;
    await attachToAppWindow();
  });

  after(async () => {
    (await store).close();
  });

  it("asks before any diagnostics leave the machine, and only once", async () => {
    await waitForHeading("Diagnostics");
    const consent = $('[data-testid="consent-step"]');
    await expect(consent).toHaveText(
      expect.stringContaining("Never your WiFi name or password"),
    );
    await expect(
      $('nav[aria-label="Setup steps"]').$("button*=Network"),
    ).toBeDisabled();

    await $("button=No thanks").click();

    await waitForHeading("Operating system");
    await expect(consent).not.toBeDisplayed();
    await expect($("button=Diagnostics off")).toBeDisplayed();
    await browser.waitUntil(
      () =>
        fs.existsSync(settingsFile()) &&
        JSON.parse(fs.readFileSync(settingsFile(), "utf8")).telemetry === false,
      {
        timeout: 10_000,
        timeoutMsg:
          "the answer never reached settings.json — the prompt would return on every launch",
      },
    );
  });

  it("names steps in the sidebar the same way the pages do", async () => {
    await expectSteps(STEPS_BEFORE_EXTENSIONS);
  });

  it("asks which board the card is for, and fits the defaults to it", async () => {
    if ((await heading()) !== "Operating system") {
      await backToStep("Operating system");
    }
    const boards = $('[aria-label="Board"]');
    const pickMaker = async (name: string) => {
      await boards.$(`button*=${name}`).click();
      await expect(boards.$(`button*=${name}`)).toHaveAttribute(
        "aria-pressed",
        "true",
      );
    };
    await expectBlocked("Next", "Choose the board this card is for");

    await pickMaker("Orange Pi");
    await expect(
      $('[aria-label="Model"] [data-board="orangepi5-plus"]'),
    ).toHaveText(expect.stringContaining("Orange Pi 5 Plus"));

    await pickMaker("Radxa");
    await expectBlocked("Next", "Choose the Radxa model");
    await expect($('[aria-label="Model"] [data-board="rock-5b"] img')).toBeDisplayed();
    await $('[aria-label="Model"] [data-board="rock-5b"]').click();
    await browser.waitUntil(
      () =>
        fs.existsSync(settingsFile()) &&
        JSON.parse(fs.readFileSync(settingsFile(), "utf8")).board === "rock-5b",
      {
        timeout: 10_000,
        timeoutMsg: "the picked board never reached settings.json",
      },
    );
    await expect($("button*=Aircast OS for Radxa ROCK 5B")).toHaveText(
      expect.stringContaining(".img.xz"),
    );
    await expect($("p*=support is in beta")).toBeDisplayed();

    await $("button=Next").click();
    await waitForHeading("Network");
    await expect($("p*=Radxa ROCK 5B has no built-in WiFi")).toBeDisplayed();

    await backToStep("Operating system");
    await pickMaker("Raspberry Pi");
    await expect($('[aria-label="Aircast OS version"]')).toBeDisplayed();
  });

  it("shows the Extensions step only for Aircast OS v1.1.0 and newer", async () => {
    const version = $('[aria-label="Aircast OS version"]');
    const pick = async (index: number, name: string) => {
      await version.click();
      await $$('[role="option"]')[index].click();
      await expect(version).toHaveText(expect.stringContaining(name));
    };
    await pick(1, "v1.0.0");
    await expectSteps(STEPS_BEFORE_EXTENSIONS);
    await pick(0, "v1.1.0");
    await expectSteps([
      "Operating system",
      "Network",
      "Access",
      "Extensions",
      "Storage",
      "Write",
    ]);
  });

  it("arrives with a drone name already filled in", async () => {
    await onNetworkStep();
    await expect($("#network-advanced")).not.toHaveAttribute("open");
    await openAdvanced("#network-advanced");
    await expect($("#hostname")).not.toHaveValue("");
  });

  it("names a missing network on Next and clears it once named", async () => {
    await onNetworkStep();
    await $("#ssid").clearValue();
    await expectBlocked("Next", "WiFi network");
    await $("#ssid").setValue("test-net");
    await expect(problems()).not.toBeDisplayed();
  });

  it("adds 4G modem and Starlink by default, until they are removed", async () => {
    await onExtensionsStep();
    expect((await offered()).slice(0, 3)).toEqual([
      "Remove 4G modem",
      "Remove Starlink",
      "Add Flight log",
    ]);
    await $('button[aria-label="Remove 4G modem"]').click();
    await $('button[aria-label="Remove Starlink"]').click();
    await browser.waitUntil(() => String(savedSettings().extensions) === "", {
      timeout: 10_000,
      timeoutMsg: "removing the default extensions was not remembered",
    });
  });

  it("says why it blocks when the hostname is cleared", async () => {
    await knownGoodNetworkState();
    await $("#hostname").clearValue();
    await expect($("#hostname-help")).toHaveText(
      "Enter a drone name to continue.",
    );
    await expectBlocked("Next", "Enter a drone name");
    await problems().$("button=Enter a drone name").click();
    await expect($("#hostname")).toBeFocused();
  });

  it("keeps a cleared hostname cleared instead of refilling it", async () => {
    await knownGoodNetworkState();
    await $("#hostname").clearValue();
    await onNetworkStep();
    await expect($("#hostname")).toHaveValue("");
  });

  it("rejects an invalid hostname with the rule it broke", async () => {
    await knownGoodNetworkState();
    await $("#hostname").setValue("Falcon_01");
    await expect($("#hostname-help")).toHaveText(
      expect.stringContaining("lowercase letters, numbers, and hyphens"),
    );
    await expectBlocked("Next", "lowercase letters, numbers and hyphens");
  });

  it("refuses to write a card with no network at all", async () => {
    await knownGoodNetworkState();
    await $("#ssid").clearValue();
    await expect($("#ssid-help")).toHaveText(
      expect.stringContaining("never comes online"),
    );
    await expectBlocked("Next", "WiFi network");
  });

  it("lets a wired device skip WiFi on purpose", async () => {
    await knownGoodNetworkState();
    await $("#ssid").clearValue();
    await $("button*=Ethernet or cellular only").click();
    await $("button=Next").click();
    await waitForHeading("Access");

    await backToStep("Network");
    await $("button*=Set up WiFi instead").click();
    await expect($("#ssid")).toBeDisplayed();
    await expectBlocked("Next", "WiFi network");
  });

  it("refuses a WiFi password the device could never join with", async () => {
    await knownGoodNetworkState();
    await $("#password").setValue("short");
    await expect($("#password-help")).toHaveText(
      expect.stringContaining("8–63 characters"),
    );
    await expectBlocked("Next", "8–63 characters");

    await $("#password").setValue("longenough");
    await expect(problems()).not.toBeDisplayed();
    await $("#password").clearValue();
  });

  it("warns about an empty WiFi password without blocking an open network", async () => {
    await knownGoodNetworkState();
    await $("#password").clearValue();
    await expect($("#password-empty")).toHaveText(
      expect.stringContaining("only if it is an open network"),
    );
    await expect(problems()).not.toBeDisplayed();

    await $("#password").setValue("longenough");
    await expect($("#password-empty")).not.toBeDisplayed();
    await $("#password").clearValue();
  });

  if (process.platform === "darwin") {
    it("says when this Mac has no saved password for the network", async () => {
      await knownGoodNetworkState();
      await $("#ssid").setValue("aircast-e2e-not-here");
      await $("button=Use this Mac's saved password").click();
      await expect($("#saved-password-error")).toHaveText(
        expect.stringContaining("no saved password for aircast-e2e-not-here"),
      );
      await expect($("#password")).toHaveValue("");
    });
  }

  it("lists every known network even when one is already picked", async () => {
    await knownGoodNetworkState();
    await $("#ssid").clearValue();
    await $('[aria-label="Show suggestions"]').click();
    await browser.waitUntil(async () => (await $$('[role="option"]').length) > 0, {
      timeout: 20_000,
      timeoutMsg: "the network list never filled — is Wi-Fi on?",
    });
    const known = await $$('[role="option"]').map((o) => o.getText());
    await browser.keys("Escape");

    await $("#ssid").setValue(known[0]);
    await browser.keys("Escape");
    await $('[aria-label="Show suggestions"]').click();
    await expect($$('[role="option"]')).toBeElementsArrayOfSize(known.length);
    await browser.keys("Escape");
  });

  it("offers the network this computer is on, or says why macOS hides it", async () => {
    await knownGoodNetworkState();
    const answer = (current: string | null, refused: boolean) =>
      browser.execute(
        (current, refused) => {
          const page = window as unknown as {
            fetch: typeof fetch;
            realFetch?: typeof fetch;
          };
          const real = page.realFetch ?? page.fetch;
          page.realFetch = real;
          const reply = (value: unknown) =>
            Promise.resolve(
              new Response(JSON.stringify(value), {
                headers: {
                  "Content-Type": "application/json",
                  "Tauri-Response": "ok",
                },
              }),
            );
          page.fetch = (input, init) =>
            String(input).endsWith("list_wifi_networks")
              ? reply({ current, nearby: [], known: [], country: null })
              : String(input).endsWith("wifi_names_refused")
                ? reply(refused)
                : real(input, init);
        },
        current,
        refused,
      );
    const reopen = async () => {
      await backToStep("Operating system");
      await onNetworkStep();
      await $("#ssid").clearValue();
      await browser.keys("Escape");
      await $('[aria-label="Look for networks again"]').click();
    };

    await answer("hangar-wifi", false);
    await reopen();
    const offer = $("button*=Use hangar-wifi");
    await offer.waitForDisplayed();
    await offer.click();
    await expect($("#ssid")).toHaveValue("hangar-wifi");
    await expect(offer).not.toBeExisting();

    await answer(null, true);
    await reopen();
    await expect($("#wifi-names-refused")).toHaveText(
      expect.stringContaining("Location Services"),
    );
    await expect($("button=Open Location Services")).toBeDisplayed();

    await browser.execute(() => {
      const page = window as unknown as {
        fetch: typeof fetch;
        realFetch: typeof fetch;
      };
      page.fetch = page.realFetch;
    });
    await reopen();
    await $("#ssid").setValue("test-net");
    await browser.keys("Escape");
  });

  it("tests the WiFi from this computer and says when it is out of range", async () => {
    await knownGoodNetworkState();
    await $("#ssid").setValue("aircast-e2e-not-here");
    await $("#password").setValue("longenough");
    await $("button=Test from this computer").click();
    await expect($("#wifi-test-result")).toHaveText(
      expect.stringContaining(
        "aircast-e2e-not-here is not in range of this computer",
      ),
      { wait: 40_000 },
    );
    await $("#password").clearValue();
  });

  it("asks nothing about Tailscale until its extension is added", async () => {
    await onAccessStep();
    await openAdvanced();
    await expect(
      $('[role="switch"][aria-label="Remote access"]'),
    ).not.toBeExisting();
    await onExtensionsStep();
    await expect($("#auth-key")).not.toBeExisting();
    await openRemoteAccess();
  });

  it("warns about a Headscale key with no control server without blocking", async () => {
    await openRemoteAccess();
    await $("button=Headscale").click();
    await $("#auth-key").setValue("hskey-auth-abc123");
    await expect($("#control-server-error")).toHaveText(
      expect.stringContaining("Enter your control server URL"),
    );
    await $("button=Next").click();
    await waitForHeading("Storage");

    await backToStep("Extensions");
    await $("#auth-key").clearValue();
    await $("button=Tailscale").click();
  });

  it("lists the Headscale users with the API key, and says when the server can't be reached", async () => {
    const closed = net.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const { port } = closed.address() as AddressInfo;
    await new Promise((resolve) => closed.close(resolve));

    await openRemoteAccess();
    await $("button=Headscale").click();
    await $("#control-server").setValue(`http://127.0.0.1:${port}`);
    await $("#auth-key").setValue("hskey-api-abc-def");
    await $('button[aria-label="About the key"]').click();
    await expect($("#auth-key-help")).toHaveText(
      expect.stringContaining("its own one-time key"),
    );
    await browser.keys("Escape");
    await expect($("#headscale-user-error")).toHaveText(
      expect.stringContaining("Couldn't reach Headscale"),
    );
    await expectBlocked("Next", "Headscale user");

    await $("#auth-key").clearValue();
    await $("#control-server").clearValue();
    await $("button=Tailscale").click();
  });

  it("mints a key per card from a Tailscale API access token", async () => {
    await openRemoteAccess();
    await $("button=Tailscale").click();
    await $("#auth-key").setValue("tskey-api-abc-def");
    await $('button[aria-label="About the key"]').click();
    await expect($("#auth-key-help")).toHaveText(
      expect.stringContaining("its own one-time key"),
    );
    await browser.keys("Escape");
    await expect($("#headscale-user")).not.toBeDisplayed();
    await expect(problems()).not.toBeDisplayed();
    await $("#auth-key").clearValue();
  });

  it("stops a Tailscale API token sent to a Headscale server on the Extensions step", async () => {
    await openRemoteAccess();
    await $("button=Headscale").click();
    await $("#control-server").setValue("https://hs.example.com");
    await $("#auth-key").setValue("tskey-api-abc-def");
    await expect($("#auth-key-mismatch")).toHaveText(
      expect.stringContaining("This is a Tailscale key"),
    );
    await expectBlocked("Next", "pick Tailscale");

    await $("button=Tailscale").click();
    await expect($("#auth-key")).toHaveValue("");
    await expect($("#auth-key-mismatch")).not.toBeDisplayed();
    await expect(problems()).not.toBeDisplayed();
    await $("button=Headscale").click();
    await $("#auth-key").clearValue();
    await $("#control-server").clearValue();
    await $("button=Tailscale").click();
  });

  it("keeps a key per control server, so neither a switch nor a restore sends one to the other", async () => {
    await openRemoteAccess();
    await $("button=Tailscale").click();
    await $("#auth-key").setValue("tskey-auth-mine");
    await $("button=Headscale").click();
    await expect($("#auth-key")).toHaveValue("");
    await $("#control-server").setValue("https://hs.example.com");
    await $("#auth-key").setValue("hskey-auth-mine");
    await $("button=Tailscale").click();
    await expect($("#auth-key")).toHaveValue("tskey-auth-mine");
    await $("button=Headscale").click();
    await expect($("#auth-key")).toHaveValue("hskey-auth-mine");
    await $("button=Tailscale").click();
    await browser.waitUntil(
      () =>
        savedKey("tailscale") === "tskey-auth-mine" &&
        savedKey("headscale") === "hskey-auth-mine" &&
        savedSettings().selfHosted === false,
      { timeout: 10_000, timeoutMsg: `each control server's key never reached ${settingsFile()}` },
    );

    seedHeadscaleBackup();
    await backToStep("Network");
    await toggleRestore();
    await pickDrone("heron");
    await $("button*=New drone").click();
    await $("button=Next").click();
    await waitForHeading("Access");
    await openRemoteAccess();
    await expect($("#control-server")).toHaveValue("https://hs.example.com");
    await expect($("#auth-key")).toHaveValue("hskey-auth-mine");
    await expect($("#auth-key-mismatch")).not.toBeExisting();

    await $("#auth-key").clearValue();
    await $("#control-server").clearValue();
    await $("button=Tailscale").click();
    await $("#auth-key").clearValue();
    await backToStep("Network");
    await toggleRestore();
    fs.rmSync(backupFile(HERON_BACKUP_ID));
  });

  it("keeps the caret where it is when editing the control server", async () => {
    await openRemoteAccess();
    await $("button=Headscale").click();
    const field = await $("#control-server");
    await field.setValue("https://hs.example.com");
    await browser.execute((el: HTMLElement) => {
      const input = el as HTMLInputElement;
      input.focus();
      input.setSelectionRange(8, 8);
      document.execCommand("insertText", false, "a");
    }, field);
    await expect(field).toHaveValue("https://ahs.example.com");
    const caret = await browser.execute(
      (el: HTMLElement) => (el as HTMLInputElement).selectionStart,
      field,
    );
    expect(caret).toBe(9);
    await field.clearValue();
    await $("button=Tailscale").click();
  });

  it("remembers every access choice, and switching one off erases nothing", async () => {
    await openRemoteAccess();
    await $("button=Headscale").click();
    await $("#control-server").setValue("https://hs.example.com");
    await $("#auth-key").setValue("hskey-auth-keep");
    await backToStep("Access");
    await $("button=Password").click();
    await $("#device-password").setValue("drone-pass-1");
    await browser.waitUntil(
      () => {
        const saved = savedSettings();
        return (
          JSON.stringify(saved.extensions).includes("@aircast/tailscale") &&
          saved.selfHosted === true &&
          saved.controlServer === "https://hs.example.com" &&
          savedKey("headscale") === "hskey-auth-keep" &&
          saved.sshMode === "password" &&
          saved.devicePassword === "drone-pass-1"
        );
      },
      { timeout: 10_000, timeoutMsg: `access choices never reached ${settingsFile()}` },
    );

    await removeRemoteAccess();
    await expect($("#auth-key")).not.toBeExisting();
    await browser.waitUntil(
      () => !JSON.stringify(savedSettings().extensions).includes("@aircast/tailscale"),
      {
        timeout: 10_000,
        timeoutMsg: "removing Tailscale was not saved",
      },
    );
    expect(savedSettings().controlServer).toBe("https://hs.example.com");
    expect(savedKey("headscale")).toBe("hskey-auth-keep");

    await openRemoteAccess();
    await expect($("#control-server")).toHaveValue("https://hs.example.com");
    await expect($("#auth-key")).toHaveValue("hskey-auth-keep");

    await $("#control-server").clearValue();
    await $("#auth-key").clearValue();
    await $("button=Tailscale").click();
    await removeRemoteAccess();
    await backToStep("Access");
    await $("#device-password").clearValue();
    await $("button=SSH key").click();
  });

  it("never prefills the stock device password", async () => {
    await onAccessStep();
    await $("button=Password").click();
    await expect($("#device-password")).toHaveValue("");
    await nextToStorage();

    await backToStep("Access");
    await $("button=SSH key").click();
  });

  it("shows SSH login first and open, with the rest under Advanced", async () => {
    await onAccessStep();
    await expect($("button=SSH key")).toBeDisplayed();
    await expect($("button=SSH key")).toHaveAttribute("aria-pressed", "true");
    await expect($("#ssh-key-help")).toBeDisplayed();
    await expect($("h2")).toHaveText("SSH login");
    await expect(
      $('[role="switch"][aria-label="Disk encryption"]'),
    ).not.toBeDisplayed();
  });

  it("persists settings to disk, on every platform", async () => {
    await knownGoodNetworkState();
    await browser.waitUntil(
      () =>
        fs.existsSync(settingsFile()) &&
        JSON.parse(fs.readFileSync(settingsFile(), "utf8")).hostname ===
          "falcon-01",
      {
        timeout: 10_000,
        timeoutMsg: `settings never reached ${settingsFile()} — the wizard would forget them on restart`,
      },
    );
  });

  it("no-trace mode changes the card, not what this computer remembers", async () => {
    await useNewestRelease();
    await onAccessStep();
    await browser.waitUntil(() => savedSettings().hostname === "falcon-01", {
      timeout: 10_000,
      timeoutMsg: "the drone name never reached the settings file",
    });

    await openAdvanced();
    const fight = $('[role="switch"][aria-label="No-trace mode"]');
    await fight.click();

    await onNetworkStep();
    await openAdvanced("#network-advanced");
    await $("#hostname").setValue("fight-01");
    await browser.waitUntil(() => savedSettings().hostname === "fight-01", {
      timeout: 10_000,
      timeoutMsg: `no-trace mode stopped settings reaching ${settingsFile()}`,
    });
    expect(savedSettings().ssid).toBe("test-net");

    await knownGoodNetworkState();
    await $("button=Next").click();
    await waitForHeading("Access");
    await fight.click();
  });

  it("no-trace mode takes a password, as long as it's long", async () => {
    await useNewestRelease();
    await onAccessStep();
    await openAdvanced();
    const fight = $('[role="switch"][aria-label="No-trace mode"]');
    await fight.click();
    await $("button=Password").click();
    await $("#device-password").setValue("drone-pass1");
    await expect($("#device-password-help")).not.toHaveText(
      expect.stringContaining("Use at least"),
    );
    await expect($("#device-password")).toHaveAttribute("aria-invalid", "false");
    await expectBlocked("Next", "at least 12 characters");
    await expect($("#device-password-help")).toHaveText(
      "Use at least 12 characters.",
    );

    await $("#device-password").setValue("drone-pass12");
    await expect(problems()).not.toBeDisplayed();

    await $("#device-password").clearValue();
    await $("button=SSH key").click();
    await fight.click();
  });

  it("won't let no-trace mode write a drone nothing can reach", async () => {
    await useNewestRelease();
    await onAccessStep();
    await openAdvanced();
    await $("button=Off").click();
    const fight = $('[role="switch"][aria-label="No-trace mode"]');
    await fight.click();
    await expect($("#fight-mode-help")).toHaveText(
      expect.stringContaining("Tailscale from the Extensions step"),
    );

    await onExtensionsStep();
    await expect($('button[aria-label="Add Tailscale"]')).toBeDisplayed();
    await expectBlocked("Next", "Add Tailscale");
    await openRemoteAccess();
    await expect(problems()).toHaveText(
      expect.stringContaining("pre-auth key"),
    );
    await $("#auth-key").setValue("tskey-auth-abc123");
    await expect(problems()).not.toBeDisplayed();

    await $("#auth-key").clearValue();
    await expect(problems()).toBeDisplayed();
    await removeRemoteAccess();
    await backToStep("Access");
    await openAdvanced();
    await fight.click();
    await $("button=SSH key").click();
  });

  it("shows what will be written before the destructive step", async () => {
    await onAccessStep();
    await nextToStorage();
    await expect($("h2=What will be written")).toBeDisplayed();
    const rows = $("dl");
    await expect(rows).toHaveText(expect.stringContaining("falcon-01.local"));
    await expect(rows).toHaveText(expect.stringContaining("test-net"));
    await expect(rows).toHaveText(expect.stringContaining("Target"));
    await expect(rows).toHaveText(expect.stringContaining("aircastd"));
    await expect(rows).toHaveText(
      expect.stringContaining("Off · sign in to link it to your account"),
    );
    await expect(rows.$("button=Sign in with Google")).toBeDisplayed();
    await expectBlocked("Flash SD Card", "Insert an SD card");
  });

  it("lists what is added first, then what is recommended", async () => {
    await backToStep("Extensions");
    await $('button[aria-label="Add Object detection"]').click();
    expect(await offered()).toEqual([
      "Remove Object detection",
      "Add Flight log",
      "Add Ground station",
      "Add 4G modem",
      "Add Starlink",
      "Add Tailscale",
      "Add Thermal view",
    ]);
    await expect($('button[aria-label="Remove Object detection"]')).toBeFocused();
    await $('button[aria-label="Remove Object detection"]').click();
    await $("button=Next").click();
    await waitForHeading("Storage");
  });

  it("puts the picked extensions on the card and remembers them", async () => {
    await backToStep("Extensions");
    expect(await offered()).toEqual([
      "Add Flight log",
      "Add Ground station",
      "Add 4G modem",
      "Add Object detection",
      "Add Starlink",
      "Add Tailscale",
      "Add Thermal view",
    ]);
    await expect($("body")).toHaveText(
      expect.stringContaining(
        "9 MB, and the drone needs internet to finish installing it",
      ),
    );
    await $('button[aria-label="Add Flight log"]').click();
    await $('button[aria-label="Add Ground station"]').click();
    await $("button=Next").click();

    await waitForHeading("Storage");
    await expect($("dl")).toHaveText(
      expect.stringContaining("Flight log, Ground station"),
    );
    expect(savedSettings().extensions).toEqual([
      "@aircast/flightlog",
      "@aircast/groundstation",
    ]);

    await $('button[aria-label="Change Extensions"]').click();
    await waitForHeading("Extensions");
    await $('button[aria-label="Remove Flight log"]').click();
    await $('button[aria-label="Remove Ground station"]').click();
    await $("button=Next").click();
    await waitForHeading("Storage");
    await expect($("dl")).toHaveText(expect.stringContaining("None"));
  });

  it("finds an extension by what it does, and a problem in a hidden one", async () => {
    await backToStep("Extensions");
    const search = $('input[aria-label="Search extensions"]');
    await $('button[aria-label="Add 4G modem"]').click();
    await search.setValue("people video");
    expect(await offered()).toEqual(["Add Object detection"]);

    await $("button=Next").click();
    await $("button=4G modem: fill in APN").click();
    await expect($('[id="@aircast/modem-apn"]')).toBeFocused();
    await expect(search).toHaveValue("");

    await search.setValue("submarine");
    await expect($("body")).toHaveText(
      expect.stringContaining("No extension matches"),
    );
    await $("button=Show all").click();
    await $('button[aria-label="Remove 4G modem"]').click();
    expect(await offered()).toHaveLength(7);
    await $("button=Next").click();
    await waitForHeading("Storage");
  });

  it("finds an extension with the store's search and says who made it and what it may do", async () => {
    await backToStep("Extensions");
    await $('input[aria-label="Search extensions"]').setValue("thremal");
    await $('button[aria-label="Add Thermal view"]').click();
    expect(await offered()).toEqual(["Remove Thermal view"]);
    const page = $("body");
    await expect(page).toHaveText(expect.stringContaining("Made by Jane Doe (@jane)"));
    await expect(page).toHaveText(expect.stringContaining("Use the cameras"));
    await $("button=Next").click();
    await waitForHeading("Storage");
    await expect($("dl")).toHaveText(expect.stringContaining("Thermal view"));

    await $('button[aria-label="Change Extensions"]').click();
    await waitForHeading("Extensions");
    await $('button[aria-label="Remove Thermal view"]').click();
    await $("button=Next").click();
    await waitForHeading("Storage");
  });

  it("asks for a picked extension's settings and remembers them", async () => {
    await backToStep("Extensions");
    await expect($('[id="@aircast/modem-apn"]')).not.toBeExisting();
    await $('button[aria-label="Add 4G modem"]').click();
    await $("button=Next").click();
    await expect($('[data-testid="step-problems"]')).toHaveText(
      expect.stringContaining("4G modem: fill in APN"),
    );
    await $('[id="@aircast/modem-apn"]').setValue("web.magticom.ge");
    await expect($('[id="@aircast/modem-pin"]')).not.toBeDisplayed();
    await $('[id="@aircast/modem-advanced"] summary').click();
    await expect($('[id="@aircast/modem-pin"]')).toBeDisplayed();
    await expect($('[id="@aircast/modem-pin"]')).toHaveAttribute("type", "password");
    await $('[id="@aircast/modem-pin"]').setValue("4821");
    await expect($('[id="@aircast/modem-metered"]')).toHaveText(
      expect.stringContaining("Automatic"),
    );
    await $("button=Next").click();
    await waitForHeading("Storage");
    expect(savedSettings().extensionSettings).toEqual({
      "@aircast/modem": { apn: "web.magticom.ge" },
    });

    await $('button[aria-label="Change Extensions"]').click();
    await waitForHeading("Extensions");
    await expect($('[id="@aircast/modem-apn"]')).toHaveValue("web.magticom.ge");
    await expect($('[id="@aircast/modem-pin"]')).toHaveValue("4821");
    await $('button[aria-label="Remove 4G modem"]').click();
    await expect($('[id="@aircast/modem-apn"]')).not.toBeExisting();
    await $("button=Next").click();
    await waitForHeading("Storage");
  });

  it("writes Tailscale's key from its own card, and lets it sign in later without one", async () => {
    await openRemoteAccess();
    await $("button=Next").click();
    await waitForHeading("Storage");
    await expect($("dl")).toHaveText(
      expect.stringContaining("Sign in once the drone is on"),
    );
    await $('button[aria-label="Change Remote access"]').click();
    await waitForHeading("Extensions");
    await $("#auth-key").setValue("tskey-auth-abc123");
    await expect($("h2*=Tailscale")).toHaveText(
      expect.stringContaining("Added"),
    );
    await $("button=Next").click();
    await waitForHeading("Storage");
    await expect($("dl")).not.toHaveText(
      expect.stringContaining("Sign in once the drone is on"),
    );
    expect(savedSettings().extensions).toEqual(["@aircast/tailscale"]);

    await backToStep("Extensions");
    await $("#auth-key").clearValue();
    await removeRemoteAccess();
    await $("button=Next").click();
    await waitForHeading("Storage");
    await expect($("dl")).not.toHaveText(
      expect.stringContaining("Remote access"),
    );
  });

  it("offers writing straight to a Rockchip board over USB, with no extensions before v1.1.0", async () => {
    await backToStep("Operating system");
    const boards = $('[aria-label="Board"]');
    await boards.$("button*=Radxa").click();
    await $('[aria-label="Model"] [data-board="rock-5b"]').click();
    await expect($("button*=Aircast OS for Radxa ROCK 5B")).toHaveText(
      expect.stringContaining(".img.xz"),
    );
    await $("button=Next").click();
    await waitForHeading("Network");
    await $("button=Next").click();
    await waitForHeading("Access");
    await openAdvanced();
    const remote = $('[role="switch"][aria-label="Remote access"]');
    await expect(remote).toHaveAttribute("aria-checked", "true");
    await expect($("#auth-key")).toBeDisplayed();
    const fight = $('[role="switch"][aria-label="No-trace mode"]');
    await fight.click();
    await expect(remote).toHaveAttribute("aria-disabled", "true");
    await expect($("#fight-mode-help")).toHaveText(
      expect.stringContaining("Finish Remote access"),
    );
    await expectBlocked("Next", "pre-auth key");
    await fight.click();
    await expect(problems()).not.toBeDisplayed();
    await $("button=Next").click();
    await waitForHeading("Storage");
    await expect($("dl")).toHaveText(expect.stringContaining("Remote access"));
    await expect($('nav[aria-label="Setup steps"]')).not.toHaveText(
      expect.stringContaining("Extensions"),
    );
    await expect($("dl")).not.toHaveText(
      expect.stringContaining("Extensions"),
    );
    await $("button=Back").click();
    await waitForHeading("Access");
    await $("button=Next").click();
    await waitForHeading("Storage");

    await expect($("h2*=Write straight to the board over USB")).toBeDisplayed();
    await expect($("p*=Waiting for the Radxa ROCK 5B in flashing mode")).toBeDisplayed();
    await expectBlocked(
      "Flash SD Card",
      "Insert an SD card or connect the board in flashing mode",
    );

    await backToStep("Operating system");
    await boards.$("button*=Raspberry Pi").click();
    await expect($('[aria-label="Aircast OS version"]')).toBeDisplayed();
  });

  it("writes a stick with no card slot only over USB, and says how to get it there", async () => {
    await backToStep("Operating system");
    const boards = $('[aria-label="Board"]');
    await boards.$("button*=OpenStick").click();
    await expect(boards.$("button*=OpenStick")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      $('[aria-label="Model"] [data-board="openstick-uz801"] img'),
    ).toBeDisplayed();
    await expect($("button*=Aircast OS for OpenStick UZ801")).toHaveText(
      expect.stringContaining(".img.xz"),
    );
    await saveShot("openstick-board");
    await onAccessStep();
    await $("button=Next").click();
    await waitForHeading("Storage");

    await expect(
      $("h2*=Put the OpenStick UZ801 in flashing mode"),
    ).toBeDisplayed();
    await expect($("li*=Hold the button next to its SIM slot")).toBeDisplayed();
    await expect($("main")).not.toHaveText(
      expect.stringContaining("Insert an SD card"),
    );
    await expectBlocked(
      "Write to OpenStick UZ801",
      "Connect the OpenStick UZ801 in flashing mode",
    );
    await saveShot("openstick-storage");

    await backToStep("Operating system");
    await boards.$("button*=Raspberry Pi").click();
    await expect($('[aria-label="Aircast OS version"]')).toBeDisplayed();
  });

  it("offers a 32-bit board only what is built for it", async () => {
    await backToStep("Operating system");
    const boards = $('[aria-label="Board"]');
    await boards.$("button*=Banana Pi").click();
    const zero = $('[aria-label="Model"] [data-board="bananapim2zero"]');
    await zero.click();
    await expect(zero.$("img")).toBeDisplayed();
    await expect($("button*=Aircast OS for Banana Pi BPI-M2 Zero")).toHaveText(
      expect.stringContaining("aircast-bananapim2zero-v1.1.0.img.xz"),
    );
    await saveShot("m2-zero-board");

    await onExtensionsStep();
    await expect(
      $("p*=There are no extensions for this board yet"),
    ).toBeDisplayed();
    await saveShot("m2-zero-extensions");

    await backToStep("Operating system");
    await boards.$("button*=Raspberry Pi").click();
    await expect($('[aria-label="Aircast OS version"]')).toBeDisplayed();
  });

  it("restores a saved backup onto the card, as the same drone or a new one", async () => {
    seedBackup();
    seedOtherDrone();
    await knownGoodNetworkState();
    await $("button=Next").click();
    await waitForHeading("Access");
    await backToStep("Network");

    await toggleRestore();
    await expect(dronePicker().$$('[role="radio"]')).toBeElementsArrayOfSize(2);
    await expect(
      dronePicker().$('[role="radio"][aria-checked="true"]'),
    ).not.toBeExisting();
    await expect($("button*=Same drone")).not.toBeExisting();
    await expectBlocked("Next", "Pick the drone whose backup goes on this card");
    await problems().$("button*=Pick the drone").click();
    await browser.waitUntil(
      () =>
        browser.execute(
          () =>
            document.activeElement?.getAttribute("role") === "radio" &&
            document.activeElement.closest(
              '[aria-labelledby="restore-drone-label"]',
            ) !== null,
        ),
      { timeout: 5_000, timeoutMsg: "the error summary didn't move focus to the drone picker" },
    );

    await pickDrone("falcon");
    await expect(problems()).not.toHaveText(
      expect.stringContaining("Pick the drone"),
    );
    await expectBlocked("Next", "same drone or a new one");

    await $("button*=New drone").click();
    await openAdvanced("#network-advanced");
    await expect($("#hostname")).toHaveValue("falcon-01");
    await $("button*=Same drone").click();
    await expect($("#hostname")).toHaveValue("falcon");

    await $("button=Next").click();
    await waitForHeading("Access");
    await nextToStorage();
    await expect($("dl")).toHaveText(expect.stringContaining("same drone"));
    expect(JSON.stringify(savedSettings())).not.toContain(BACKUP_ID);

    await backToStep("Network");
    await toggleRestore();
    await openAdvanced("#network-advanced");
    await $("#hostname").setValue("falcon-01");
    fs.rmSync(backupFile(OWEL_BACKUP_ID));
  });

  it("keeps the restore out of the way under Advanced, and says when a backup records nothing about the card", async () => {
    seedBackup();
    await knownGoodNetworkState();
    const restore = $('[role="switch"][aria-label="Restore settings"]');
    await expect(restore).toBeDisplayed();
    await $("#network-advanced").$("summary").click();
    await expect(restore).not.toBeDisplayed();

    await toggleRestore();
    await expect($("#restore-no-card")).not.toBeExisting();
    await pickDrone("falcon");
    await expect($("#restore-no-card")).toHaveText(
      expect.stringContaining("doesn't record no-trace mode, encryption or remote access"),
    );
    await toggleRestore();
  });

  it("brings a backup's no-trace mode, encryption and tailnet node back onto the card", async () => {
    seedCardBackup();
    seedBackup();
    await useNewestRelease();
    await knownGoodNetworkState();
    await $("button=Next").click();
    await waitForHeading("Access");
    await backToStep("Network");

    await toggleRestore();
    await pickDrone("falcon");
    await expect($("#restore-chosen")).toHaveText(
      expect.stringContaining("newest backup"),
    );
    await expect($("#restore-no-card")).not.toBeExisting();
    const versions = $("#restore-versions");
    await expect(versions).not.toHaveAttribute("open");
    await versions.$("summary").click();
    await expect(versions.$$('[role="radio"]')).toBeElementsArrayOfSize(2);
    await versions.$$("label")[1].click();
    await expect($("#restore-chosen")).toHaveText(
      expect.stringContaining("an earlier backup"),
    );
    await expect($("#restore-no-card")).toBeDisplayed();
    await versions.$$("label")[0].click();
    await expect($("#restore-no-card")).not.toBeExisting();

    await $("button*=Same drone").click();
    await openAdvanced("#network-advanced");
    await expect($("#hostname")).toHaveValue("falcon");
    await $("button=Next").click();
    await waitForHeading("Access");

    await expect(
      $('[role="switch"][aria-label="No-trace mode"]'),
    ).toHaveAttribute("aria-checked", "true");
    await expect($("h2*=No-trace mode")).toHaveText(
      expect.stringContaining("from backup"),
    );
    await expect(
      $('[role="switch"][aria-label="Disk encryption"]'),
    ).toHaveAttribute("aria-checked", "true");
    await expect($("#tang-server-0")).toHaveValue("http://127.0.0.1:1");
    await expect($("#tang-server-1")).not.toBeExisting();
    await expect($("h2*=SSH login")).toHaveText(
      expect.stringContaining("from backup"),
    );
    await expect($("#device-password-hint")).toHaveText(
      expect.stringContaining("Backups don't carry the drone's password"),
    );
    await expect($("#device-password-help")).not.toHaveText(
      expect.stringContaining("Use at least"),
    );
    await expect($("label=New password for pi")).toBeDisplayed();
    await expectBlocked("Next", "at least 12 characters");
    await expect($("#device-password-help")).toHaveText(
      "Use at least 12 characters.",
    );
    await browser.waitUntil(
      () => savedSettings().tangCloud === true && savedSettings().sshMode === "password",
      { timeout: 10_000, timeoutMsg: "the backup's Cloud unlock and password login were not preset" },
    );

    await $('[role="switch"][aria-label="Disk encryption"]').click();
    await openAdvanced();
    await $("button=Off").click();
    await onExtensionsStep();
    await expect($("#remote-rejoins")).toHaveText(
      expect.stringContaining("rejoins your tailnet as the same node"),
    );
    await expect($("h2*=Tailscale")).toHaveText(
      expect.stringContaining("from backup"),
    );
    await expect(
      $('button[aria-label="Remove Tailscale"]'),
    ).not.toBeExisting();
    await $("button=Next").click();
    await waitForHeading("Storage");
    const rows = $("dl");
    await expect(rows).toHaveText(
      expect.stringContaining("Rejoins your tailnet as falcon · no key needed"),
    );
    await expect(rows).toHaveText(expect.stringContaining("from backup"));
    await expect(rows).not.toHaveText(
      expect.stringContaining("needs remote access"),
    );

    await backToStep("Access");
    await $('[role="switch"][aria-label="No-trace mode"]').click();
    await $("button=SSH key").click();
    await backToStep("Network");
    await toggleRestore();
    await openAdvanced("#network-advanced");
    await $("#hostname").setValue("falcon-01");
    fs.rmSync(backupFile(CARD_BACKUP_ID));
  });

  it("restores a saved backup onto a card straight from Devices", async () => {
    seedBackup();
    await $('nav[aria-label="Fleet"]').$("button*=Devices").click();
    await waitForHeading("Devices");
    await $(`[data-backup="${BACKUP_ID}"]`).$("button*=Restore onto a card").click();

    await waitForHeading("Network");
    await expect(
      $('[role="switch"][aria-label="Restore settings"]'),
    ).toHaveAttribute("aria-checked", "true");
    await expect(
      dronePicker().$("label*=falcon").$('[role="radio"]'),
    ).toHaveAttribute("aria-checked", "true");
    await expect($("#restore-chosen")).toHaveText(
      expect.stringContaining("falcon's newest backup"),
    );
    await expect($("button*=Same drone")).toHaveAttribute("aria-pressed", "false");
    await expect($("button*=New drone")).toHaveAttribute("aria-pressed", "false");
    await expectBlocked("Next", "same drone or a new one");
    await toggleRestore();
  });

  it("offers background backups once there is a backup, and remembers Not now", async () => {
    seedBackup();
    await $('nav[aria-label="Fleet"]').$("button*=Devices").click();
    await waitForHeading("Devices");

    const prompt = $("#background-prompt");
    await expect(prompt).toHaveText(
      expect.stringContaining("Keep backing up your drones in the background?"),
    );
    const toggle = $(
      '[role="switch"][aria-label="Keep backing up drones in the background"]',
    );
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    await prompt.$("button=Not now").click();
    await expect(prompt).not.toBeExisting();
    await browser.waitUntil(() => savedSettings().backgroundBackups === false, {
      timeout: 10_000,
      timeoutMsg: "Not now was not remembered — the prompt would come back",
    });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await $('nav[aria-label="Fleet"]').$("button*=Devices").click();
  });

  it("lists saved backups under Devices, and deletes one only when confirmed", async () => {
    seedBackup();
    await $('nav[aria-label="Fleet"]').$("button*=Devices").click();
    await waitForHeading("Devices");

    const row = $(`[data-backup="${BACKUP_ID}"]`);
    await expect(row).toHaveText(expect.stringContaining("falcon"));
    await row.$('button[aria-label="Delete the falcon backup"]').click();
    expect(fs.existsSync(backupFile())).toBe(true);
    await row.$("button=Delete backup").click();
    await expect(row).not.toBeExisting();
    expect(fs.existsSync(backupFile())).toBe(false);

    await $('nav[aria-label="Fleet"]').$("button*=Devices").click();
  });

  it("sends you back to the step that owns a setting you want to change", async () => {
    await onAccessStep();
    await nextToStorage();

    await $('button[aria-label="Change Image"]').click();
    await waitForHeading("Operating system");
  });
});
