import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const GRAPHQL = "https://api.cloudflare.com/client/v4/graphql";
const POSTHOG_BATCH = "https://us.i.posthog.com/batch/";
const ZONE = "75edae5302a943c773765faa8bcb8955";
const HOST = "downloads.aircast.one";
const UPDATER = /^tauri-plugin-updater\//;
const NOT_A_PERSON =
  /bot|crawl|spider|slurp|facebookexternalhit|GoogleOther|\(compatible;|^node$|^curl\/|^wget\//i;
const ARTIFACT = /^\/flasher\/v([^/]+)\/(macos|windows|linux)\/(.+)$/;
const INSTALLER = /\.(dmg|exe|AppImage|deb|rpm)$/;

export function classify(path, userAgent) {
  const updater = UPDATER.test(userAgent);
  if (!updater && NOT_A_PERSON.test(userAgent)) return null;
  if (path === "/flasher/latest.json")
    return updater ? { kind: "update_check", os: null, version: null } : null;
  const artifact = path.match(ARTIFACT);
  if (!artifact || /\.(sig|sha256)$/.test(artifact[3])) return null;
  const [, version, os, file] = artifact;
  if (updater) return { kind: "update_download", os, version };
  return INSTALLER.test(file) ? { kind: "download", os, version } : null;
}

const eventUuid = (key) => {
  const h = createHash("sha256").update(key).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export function summarize(rows, day) {
  const groups = rows
    .map(({ count, dimensions: d }) => ({
      count,
      ip: d.clientIP,
      country: d.clientCountryName,
      what: classify(d.clientRequestPath, d.userAgent),
    }))
    .filter(({ what }) => what !== null)
    .reduce((acc, { count, ip, country, what }) => {
      const key = [what.kind, what.os, what.version, country].join("|");
      const prev = acc.get(key) ?? { ...what, country, requests: 0, ips: new Set() };
      return new Map(acc).set(key, {
        ...prev,
        requests: prev.requests + count,
        ips: new Set([...prev.ips, ip]),
      });
    }, new Map());
  return [...groups.entries()].map(([key, g]) => ({
    event: `edge_${g.kind}`,
    distinct_id: "cloudflare-edge",
    uuid: eventUuid(`${day}|${key}`),
    timestamp: `${day}T12:00:00Z`,
    properties: {
      $process_person_profile: false,
      day,
      os: g.os,
      version: g.version,
      country: g.country,
      requests: g.requests,
      installs: g.ips.size,
    },
  }));
}

export const dayBefore = (now, back) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back))
    .toISOString()
    .slice(0, 10);

const QUERY = `query($zone: String!, $start: Time!, $end: Time!) {
  viewer { zones(filter: { zoneTag: $zone }) {
    httpRequestsAdaptiveGroups(limit: 10000, filter: {
      datetime_geq: $start, datetime_lt: $end,
      clientRequestHTTPHost: "${HOST}", clientRequestPath_like: "/flasher/%",
      clientRequestPath_neq: "/flasher/releases.json", userAgent_neq: "node"
    }) { count avg { sampleInterval } dimensions { clientRequestPath userAgent clientCountryName clientIP } }
  } }
}`;

async function requestsOn(day, token) {
  const end = new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();
  const res = await fetch(GRAPHQL, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      query: QUERY,
      variables: { zone: ZONE, start: `${day}T00:00:00Z`, end },
    }),
  });
  const body = await res.json();
  if (body.errors?.length) throw new Error(`Cloudflare: ${body.errors[0].message}`);
  return body.data.viewer.zones[0]?.httpRequestsAdaptiveGroups ?? [];
}

export const isHistorical = (day, now) => day <= dayBefore(now, 3);

async function ship(events, key, historical) {
  if (events.length === 0) return;
  const res = await fetch(POSTHOG_BATCH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_key: key, historical_migration: historical, batch: events }),
  });
  if (!res.ok) throw new Error(`PostHog: ${res.status} ${await res.text()}`);
}

async function main(daysBack) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const key = process.env.POSTHOG_KEY;
  if (!token || !key) throw new Error("Set CLOUDFLARE_API_TOKEN and POSTHOG_KEY");
  const days = Array.from({ length: daysBack }, (_, i) => dayBefore(new Date(), daysBack - i));
  const copyDay = async (day) => {
    const rows = await requestsOn(day, token);
    const sampling = Math.max(1, ...rows.map((r) => r.avg?.sampleInterval ?? 1));
    if (sampling > 1)
      return { copied: false, line: `${day}: Cloudflare sampled 1 in ${sampling}, not copied` };
    const events = summarize(rows, day);
    await ship(events, key, isHistorical(day, new Date()));
    return {
      copied: true,
      line: `${day}: ${events
        .map((e) => `${e.event} ${e.properties.os ?? ""} ${e.properties.country} ×${e.properties.requests}`)
        .join(", ") || "nothing"}`,
    };
  };
  const results = await days.reduce(
    async (done, day) => [...(await done), await copyDay(day)],
    Promise.resolve([]),
  );
  console.log(results.map((r) => r.line).join("\n"));
  if (results.some((r) => !r.copied)) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  await main(Number(process.argv[2] ?? 7));
