import { gte } from "semver";
import type { ExtensionOffer, ExtensionSettings, SetupField } from "@/types";

export const CLOUD = "@aircast/cloud";

export const FIRST_WITH_EXTENSIONS = "1.1.0";

export function takesExtensions(image: string | null): boolean {
  const version = image?.match(/(?:^|-)v(\d+\.\d+\.\d+)/)?.[1];
  return version !== undefined && gte(version, FIRST_WITH_EXTENSIONS);
}

export const ADDED_BY_DEFAULT = ["@aircast/modem", "@aircast/starlink"];

const RECOMMENDED = ["@aircast/groundstation", "@aircast/flightlog"];

export const isRecommended = (offer: ExtensionOffer): boolean =>
  RECOMMENDED.includes(offer.id);

export function sortOffers(
  offers: ExtensionOffer[],
  picked: string[],
): ExtensionOffer[] {
  return [...offers].sort(
    (a, b) =>
      Number(picked.includes(b.id)) - Number(picked.includes(a.id)) ||
      Number(isRecommended(b)) - Number(isRecommended(a)) ||
      a.name.localeCompare(b.name),
  );
}

export function searchOffers(
  offers: ExtensionOffer[],
  query: string,
): ExtensionOffer[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return offers.filter(({ id, name, summary, category }) => {
    const text = [id, name, summary, category].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function foundOffers(
  offers: ExtensionOffer[],
  query: string,
  fromStore: string[],
): ExtensionOffer[] {
  const best = fromStore.flatMap((id) =>
    offers.filter((offer) => offer.id === id),
  );
  return [...new Set([...best, ...searchOffers(offers, query)])];
}

export function pickedExtensions(
  offers: ExtensionOffer[] | undefined,
  saved: string[],
  needed: string[],
): string[] {
  const wanted = [...new Set([...saved, ...needed])];
  return offers === undefined
    ? saved
    : wanted.filter((id) => offers.some((offer) => offer.id === id));
}

export function togglePick(saved: string[], id: string, on: boolean): string[] {
  return on ? [...new Set([...saved, id])] : saved.filter((one) => one !== id);
}

export function setupValue(
  field: SetupField,
  saved: Record<string, string> | undefined,
): string {
  const value = saved?.[field.name];
  const usable =
    value !== undefined &&
    (field.options.length === 0 ||
      field.options.some((option) => option.value === value));
  return usable ? value : field.value;
}

export function optionalSummary(
  fields: SetupField[],
  saved: Record<string, string> | undefined,
): string {
  return fields
    .map((field) => {
      const value = setupValue(field, saved);
      const shown =
        field.options.find((option) => option.value === value)?.label ?? value;
      return value === field.value || field.type === "password"
        ? field.label
        : `${field.label}: ${shown}`;
    })
    .join(", ");
}

const setups = (offers: ExtensionOffer[] | undefined, picked: string[]) =>
  (offers ?? []).filter(
    (offer) => offer.setup.length > 0 && picked.includes(offer.id),
  );

export function pickedSettings(
  offers: ExtensionOffer[] | undefined,
  picked: string[],
  saved: ExtensionSettings,
): ExtensionSettings {
  return Object.fromEntries(
    setups(offers, picked).map((offer) => [
      offer.id,
      Object.fromEntries(
        offer.setup.map((field) => [
          field.name,
          setupValue(field, saved[offer.id]),
        ]),
      ),
    ]),
  );
}

const isKey = (field: SetupField): boolean => field.type === "password";

export const isMain = (offer: ExtensionOffer, field: SetupField): boolean =>
  field.required || (offer.tunnel && isKey(field));

export const NO_WAY_IN =
  "Add a VPN with its key — in no-trace mode a VPN is the only way in";

const emptyKeys = (
  offer: ExtensionOffer,
  saved: Record<string, string> | undefined,
): SetupField[] =>
  offer.setup.filter(
    (field) => isKey(field) && setupValue(field, saved).trim() === "",
  );

export function vpns(
  offers: ExtensionOffer[] | undefined,
  picked: string[],
  saved: ExtensionSettings,
  rejoining: string[],
): string[] {
  return (offers ?? [])
    .filter(
      (offer) =>
        offer.tunnel &&
        picked.includes(offer.id) &&
        (rejoining.includes(offer.id) ||
          emptyKeys(offer, saved[offer.id]).length === 0),
    )
    .map((offer) => offer.id);
}

export function wayInField(
  offers: ExtensionOffer[],
  picked: string[],
  saved: ExtensionSettings,
): string {
  const tunnels = offers.filter((offer) => offer.tunnel);
  const added = tunnels.find((offer) => picked.includes(offer.id));
  return added === undefined
    ? addButtonId(tunnels[0]?.id ?? "")
    : setupFieldId(added.id, emptyKeys(added, saved[added.id])[0]?.name ?? "");
}

export const addButtonId = (extension: string): string => `add-${extension}`;

export const setupFieldId = (extension: string, field: string): string =>
  `${extension}-${field}`;

export function missingSettings(
  offers: ExtensionOffer[] | undefined,
  picked: string[],
  saved: ExtensionSettings,
): { message: string; field: string }[] {
  return setups(offers, picked).flatMap((offer) =>
    offer.setup
      .filter(
        (field) =>
          field.required && setupValue(field, saved[offer.id]).trim() === "",
      )
      .map((field) => ({
        message: `${offer.name}: fill in ${field.label}`,
        field: setupFieldId(offer.id, field.name),
      })),
  );
}

export const withSetting = (
  saved: ExtensionSettings,
  extension: string,
  field: string,
  value: string,
): ExtensionSettings => ({
  ...saved,
  [extension]: { ...saved[extension], [field]: value },
});

export const isPassword = (
  offers: ExtensionOffer[] | undefined,
  extension: string,
  field: string,
): boolean =>
  (offers ?? []).some(
    (offer) =>
      offer.id === extension &&
      offer.setup.some((f) => f.name === field && f.type === "password"),
  );

export const withPasswords = (
  saved: ExtensionSettings,
  passwords: ExtensionSettings,
): ExtensionSettings => ({
  ...saved,
  ...Object.fromEntries(
    Object.entries(passwords).map(([id, values]) => [
      id,
      { ...saved[id], ...values },
    ]),
  ),
});
