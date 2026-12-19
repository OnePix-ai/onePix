import { isBailianChatOrigin, isBailianMediaOrigin } from "@onepix/model-ports";
import {
  isExactSingleLabelHttpsOrigin,
  providerTemplateSupportsProxy,
  type ProviderEditableField,
  type ProviderProfileId,
  type SafeProviderProfileV4,
  type StrictJsonRecord,
} from "@onepix/model-ports";
import type { AppLocale } from "../../localization/core.js";
import { localizedProviderAlias, localizedProviderName } from "../../localization/provider-names.js";

type Api = Window["onePix"];
export type RendererProviderProfile = Awaited<
  ReturnType<Api["providers"]["list"]>
>[number];
export type RendererProviderTemplate = Awaited<
  ReturnType<Api["providers"]["templates"]>
>[number];
export type ProviderCreateCommand = Parameters<Api["providers"]["create"]>[0];
export type ProviderUpdateCommand = Parameters<Api["providers"]["update"]>[0];

export type ProviderOperationAction =
  | "default"
  | "disable"
  | "enable"
  | "refresh"
  | "remove"
  | "save"
  | "test";

export interface ProviderOperationState {
  readonly action: ProviderOperationAction;
  readonly token: number;
}

export type ProviderOperationMap = ReadonlyMap<
  ProviderProfileId,
  ProviderOperationState
>;

export type ProviderFieldValue = boolean | string;
export type ProviderFieldValues = Readonly<Record<string, ProviderFieldValue>>;

const limitNames = new Set<keyof SafeProviderProfileV4["limits"]>([
  "concurrency",
  "connect_timeout_ms",
  "first_byte_timeout_ms",
  "idle_timeout_ms",
  "max_attempts",
  "retry_base_delay_ms",
  "retry_max_delay_ms",
  "total_timeout_ms",
]);

export function canonicalProviderAlias(value: string): string | undefined {
  const alias = value.trim().replace(/[\p{White_Space}]+/gu, " ");
  return [...alias].length >= 1 &&
      [...alias].length <= 64 &&
      !/[\p{Cc}\p{Cf}]/gu.test(alias)
    ? alias
    : undefined;
}

export function normalizedProviderAlias(value: string): string | undefined {
  return canonicalProviderAlias(value)?.normalize("NFKC").toLowerCase();
}

export function providerAliasConflict(
  value: string,
  providerId: string,
  profiles: readonly RendererProviderProfile[],
  exceptProfileId?: ProviderProfileId,
): boolean {
  const normalized = normalizedProviderAlias(value);
  return normalized !== undefined && profiles.some((profile) =>
    profile.provider_id === providerId &&
    profile.profile_id !== exceptProfileId &&
    normalizedProviderAlias(profile.alias) === normalized
  );
}

export function suggestedProviderAlias(
  template: RendererProviderTemplate,
  profiles: readonly RendererProviderProfile[],
  locale?: AppLocale,
): string {
  const cleanedDisplayName = (locale === undefined ? template.display_name : localizedProviderName(template, locale))
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .trim()
    .replace(/[\p{White_Space}]+/gu, " ");
  const truncatedDisplayName = [...cleanedDisplayName].slice(0, 64).join("").trimEnd();
  const base = canonicalProviderAlias(truncatedDisplayName) ?? template.provider_id;
  const used = new Set(profiles.filter(({ provider_id }) =>
    provider_id === template.provider_id
  ).map(profile => normalizedProviderAlias(locale === undefined ? profile.alias : localizedProviderAlias(profile, locale))));
  if (!used.has(normalizedProviderAlias(base))) return base;
  for (let ordinal = 2; ordinal <= profiles.length + 2; ordinal += 1) {
    const suffix = ` ${String(ordinal)}`;
    const candidate = `${[...base].slice(0, 64 - suffix.length).join("").trimEnd()}${suffix}`;
    if (!used.has(normalizedProviderAlias(candidate))) return candidate;
  }
  return base;
}

function endpointProgress(template: RendererProviderTemplate): string | undefined {
  return template.profile_defaults.endpoint.kind === "comfyui-local"
    ? template.profile_defaults.endpoint.progress
    : undefined;
}

export function initialProviderFieldValues(
  template: RendererProviderTemplate,
): ProviderFieldValues {
  const values: Record<string, ProviderFieldValue> = {};
  for (const field of template.editable_fields) {
    switch (field.kind) {
      case "origin":
        values[field.name] = template.profile_defaults.endpoint.origin;
        break;
      case "model-id":
        values[field.name] = template.profile_defaults.models[0]?.model_id ?? "";
        break;
      case "boolean":
        values[field.name] = field.default ?? false;
        break;
      case "enum":
        values[field.name] = field.name === "progress"
          ? endpointProgress(template) ?? field.default ?? field.options[0]!
          : field.default ?? field.options[0]!;
        break;
      case "integer":
        values[field.name] = String(
          limitNames.has(field.name as keyof SafeProviderProfileV4["limits"])
            ? template.profile_defaults.limits[
                field.name as keyof SafeProviderProfileV4["limits"]
              ]
            : field.default ?? field.minimum ?? 0,
        );
        break;
      case "single-line":
        values[field.name] = field.default ?? "";
        break;
    }
  }
  return Object.freeze(values);
}

function exactOrigin(
  value: string,
  template: RendererProviderTemplate,
  endpointPolicy: Extract<ProviderEditableField, { kind: "origin" }>["endpoint_policy"],
  hostnameSuffixes: readonly string[] | undefined,
  options: readonly string[] | undefined,
): boolean {
  if (options !== undefined) return options.includes(value);
  if (endpointPolicy === "bailian-chat") return isBailianChatOrigin(value);
  if (endpointPolicy === "bailian-media") return isBailianMediaOrigin(value);
  if (endpointPolicy === "single-label-https-suffix") {
    return isExactSingleLabelHttpsOrigin(value, hostnameSuffixes);
  }
  if (endpointPolicy === "https-or-loopback") {
    return isExactLoopbackOrigin(value) || isExactHttpsOrigin(value);
  }
  if (
    template.profile_defaults.endpoint.kind === "comfyui-local" ||
    template.profile_defaults.endpoint.kind === "local-http"
  ) {
    return isExactLoopbackOrigin(value);
  }
  return isExactHttpsOrigin(value);
}

function isExactHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.hostname.includes("*") &&
      value === url.origin;
  } catch {
    return false;
  }
}

function isExactLoopbackOrigin(value: string): boolean {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  return match !== null && Number(match[1]) <= 65_535;
}

export function providerProfileFieldValues(
  template: RendererProviderTemplate,
  profile: RendererProviderProfile,
): ProviderFieldValues {
  const values = { ...initialProviderFieldValues(template) };
  for (const field of template.editable_fields) {
    if (field.kind === "origin") {
      values[field.name] = profile.endpoint.origin;
    } else if (template.template_id === "alibaba-qwen" && field.name === "base_path" && profile.bailian_chat_protocol) {
      values[field.name] = profile.bailian_chat_protocol === "dashscope" ? "/api/v1" : "/compatible-mode/v1";
    } else if (field.kind === "model-id") {
      values[field.name] = profile.models[0]?.model_id ?? "";
    } else if (
      field.kind === "enum" &&
      field.name === "progress" &&
      profile.endpoint.kind === "comfyui-local"
    ) {
      values[field.name] = profile.endpoint.progress;
    } else if (
      field.kind === "integer" &&
      limitNames.has(field.name as keyof SafeProviderProfileV4["limits"])
    ) {
      const value = profile.editable_limits[
        field.name as keyof SafeProviderProfileV4["limits"]
      ];
      if (value !== undefined) values[field.name] = String(value);
    } else {
      const value = profile.editable_config[field.name];
      if (typeof value === "number") values[field.name] = String(value);
      else if (typeof value === "boolean" || typeof value === "string") {
        values[field.name] = value;
      }
    }
  }
  if (providerTemplateSupportsProxy(template)) {
    values.proxy = profile.endpoint.kind === "https" ? profile.endpoint.proxy?.origin ?? "" : "";
  }
  return Object.freeze(values);
}

export function providerSettingsFieldTemplate(
  template: RendererProviderTemplate,
): RendererProviderTemplate {
  return {
    ...template,
    editable_fields: template.editable_fields.filter((field) => field.kind !== "model-id"),
  };
}

export function providerFieldsValid(
  template: RendererProviderTemplate,
  values: ProviderFieldValues,
): boolean {
  return template.editable_fields.every((field) => {
    const value = values[field.name];
    if (
      "placeholder" in field &&
      field.placeholder !== undefined &&
      value === field.placeholder
    ) {
      return false;
    }
    switch (field.kind) {
      case "origin":
        return typeof value === "string" && exactOrigin(
          value,
          template,
          field.endpoint_policy,
          field.hostname_suffixes,
          field.options,
        );
      case "model-id":
        return typeof value === "string" && value.length >= 1 && value.length <= 128;
      case "boolean":
        return typeof value === "boolean";
      case "enum":
        return typeof value === "string" && field.options.includes(value);
      case "integer": {
        const parsed = typeof value === "string" ? Number(value) : Number.NaN;
        return Number.isSafeInteger(parsed) &&
          (field.minimum === undefined || parsed >= field.minimum) &&
          (field.maximum === undefined || parsed <= field.maximum);
      }
      case "single-line":
        return typeof value === "string" &&
          !/[\r\n\p{Cc}\p{Cf}]/u.test(value) &&
          (!closedResourceIdentifierNames.has(field.name) ||
            isClosedResourceIdentifier(value)) &&
          (field.minimum === undefined || [...value].length >= field.minimum) &&
          (field.maximum === undefined || [...value].length <= field.maximum);
    }
  });
}

const closedResourceIdentifierNames = new Set(["account_id"]);

function isClosedResourceIdentifier(value: string): boolean {
  return /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$/u.test(value);
}

export function providerCreateCommand(
  template: RendererProviderTemplate,
  alias: string,
  values: ProviderFieldValues,
): ProviderCreateCommand {
  return {
    alias,
    ...providerEditableCommandFields(template, values),
    template_id: template.template_id,
  };
}

export function providerUpdateCommand(
  template: RendererProviderTemplate,
  alias: string,
  values: ProviderFieldValues,
  profileId: ProviderProfileId,
): ProviderUpdateCommand {
  return {
    alias,
    ...providerEditableCommandFields(template, values),
    profile_id: profileId,
  };
}

function providerEditableCommandFields(
  template: RendererProviderTemplate,
  values: ProviderFieldValues,
): Omit<ProviderCreateCommand, "alias" | "template_id"> {
  const endpoint: { origin?: string; progress?: "http" | "websocket" } = {};
  const config: Record<string, StrictJsonRecord[string]> = {};
  const limits: NonNullable<ProviderCreateCommand["limits"]> = {};
  for (const field of template.editable_fields) {
    const value = values[field.name];
    if (field.kind === "origin" && typeof value === "string") {
      endpoint.origin = value;
    } else if (
      field.kind === "enum" &&
      field.name === "progress" &&
      (value === "http" || value === "websocket")
    ) {
      endpoint.progress = value;
    } else if (
      field.kind === "integer" &&
      limitNames.has(field.name as keyof SafeProviderProfileV4["limits"]) &&
      typeof value === "string"
    ) {
      limits[field.name as keyof SafeProviderProfileV4["limits"]] = Number(value);
    } else if (
      field.kind !== "origin" &&
      field.kind !== "model-id" &&
      !(field.kind === "enum" && field.name === "progress")
    ) {
      if (value !== undefined) {
        config[field.name] = field.kind === "integer" && typeof value === "string"
          ? Number(value)
          : value;
      }
    }
  }
  return {
    ...(Object.keys(config).length === 0 ? {} : { config }),
    ...(Object.keys(endpoint).length === 0 ? {} : { endpoint }),
    ...(Object.keys(limits).length === 0 ? {} : { limits }),
  };
}

export function safeProviderErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object" || !("code" in error)) {
    return undefined;
  }
  return typeof error.code === "string" ? error.code : undefined;
}
