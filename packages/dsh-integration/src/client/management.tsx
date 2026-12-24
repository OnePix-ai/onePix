import { Context } from "@deepseek-ai/cordis";
import type { SettingsSectionViewProps } from "@deepseek-ai/dsh-client-ui-settings/client";
import type { PropsRenderFactories, SlotMap } from "@deepseek-ai/dsh-client-ui-slots/client";
import {
  createContext, useContext, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes,
  type InputHTMLAttributes, type ReactNode,
} from "react";
import { createSlotHost, updateHost, renderSlotTree } from "./host.js";
import { getClient } from "./modules.js";

type SettingsContents = {
  preferences: Readonly<Record<string, ReactNode>>;
  groups: Readonly<Record<string, { label: string; content: ReactNode }>>;
};
const Contents = createContext<SettingsContents>({ preferences: {}, groups: {} });
const general: SettingsSectionViewProps = { id: "general", close: () => {} };
function SettingsPage({ renderFactorySlot }: PropsRenderFactories) {
  return renderFactorySlot("settings.section.view", general);
}

/** Mount the official inline Settings section on the existing route. Grant
 * only its section and group registrations. No remote settings document,
 * account, release action or global shortcut is available inside this page. */
function settingsPage(locale: string) {
  const ctx = createSlotHost(locale);
  const plugin = new Context();
  const dispose = () => { void ctx.fiber.dispose(); };
  ctx.effect(() => () => { void plugin.fiber.dispose(); });
  const slots = ctx.slots;
  plugin.provide("slots", {
    register: slots.register.bind(slots),
    registerFactory: slots.registerFactory.bind(slots),
    subscribe: slots.subscribe.bind(slots),
    getVersion: slots.getVersion.bind(slots),
    entriesOfSlot(name: "settings.general.group") {
      return slots.entriesOfSlot(name).filter(({ options }) =>
        options.id === "general" || options.id?.startsWith("onepix."));
    },
    inject(name: keyof SlotMap & string, attach: () => () => void) {
      if (name === "settings.section" || name === "settings.general.group") {
        return slots.inject(name, attach);
      }
    },
  });
  const language = ctx.locale;
  plugin.provide("locale", {
    ...language,
    register(ns: string, words: Record<string, Record<string, string>>) {
      // The embedded page has no separate modal heading.
      return language.register(ns, Object.fromEntries(Object.entries(words).map(([key, dictionary]) =>
        [key, { ...dictionary, "general.nav": dictionary.title ?? dictionary["general.nav"] ?? "" }])));
    },
  });
  plugin.provide("remote", { $host: { isLoopback: false } });
  plugin.provide("remoteAccess", { whenAccess() {} });
  try {
    getClient().settings.apply(plugin);
    slots.register({ name: "root" }, SettingsPage);
    return { ctx, root: renderSlotTree(ctx), dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}

type SettingsRegistrationProps = {
  ctx: Context;
  id: string;
  order: number;
  label?: string;
};

/** Each host contribution follows its React lifetime. The registered slot
 * reads current content from React so changing language preserves drafts. */
function SettingsRegistration({ ctx, id, order, label }: SettingsRegistrationProps) {
  const title = useRef(label);
  const group = label !== undefined;
  useLayoutEffect(() => { title.current = label; }, [label]);
  useLayoutEffect(() => {
    const item = { id: "onepix." + id, order: 100 + order };
    if (group) {
      return ctx.slots.register({
        name: "settings.general.group", ...item, label: () => title.current ?? "",
      }, function Group() { return useContext(Contents).groups[id]?.content; });
    }
    return ctx.slots.register({ name: "settings.general.item", ...item },
      function Preference() { return useContext(Contents).preferences[id]; });
  }, [ctx, id, order, group]);
  return null;
}

export function ManagementSettings({ locale, ...contents }: SettingsContents & { locale: string }) {
  const [page, setPage] = useState<ReturnType<typeof settingsPage>>();
  const initialLocale = useRef(locale);
  useLayoutEffect(() => {
    const settings = settingsPage(initialLocale.current);
    setPage(settings);
    return settings.dispose;
  }, []);
  useLayoutEffect(() => { if (page) updateHost(page.ctx, { locale }); }, [locale, page]);
  if (!page) return null;
  return <Contents.Provider value={contents}>
    {Object.keys(contents.preferences).map((id, order) =>
      <SettingsRegistration key={id} ctx={page.ctx} id={id} order={order} />)}
    {Object.entries(contents.groups).map(([id, { label }], order) =>
      <SettingsRegistration key={id} ctx={page.ctx} id={id} order={order} label={label} />)}
    {page.root}
  </Contents.Provider>;
}

export function ManagementAction(props: ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean }) {
  const { Button } = getClient().primitives;
  const { primary, ...rest } = props;
  return <Button variant={primary ? "primary" : "outline"} {...rest} />;
}

export function ManagementChoice(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { Pill } = getClient().primitives;
  return <Pill active={props["aria-pressed"] === true} {...props} />;
}

type InputProps = InputHTMLAttributes<HTMLInputElement> & { icon?: ReactNode };

export function ManagementInput(props: InputProps) {
  const { Input } = getClient().primitives;
  const { className, ...rest } = props;
  return <Input {...rest} className={className ? "management-input " + className : "management-input"} />;
}

export function ManagementSearch(props: InputProps) {
  return <ManagementInput {...props} type="search" />;
}

export function ManagementCheckbox(props: {
  label: string; checked: boolean; disabled?: boolean; onChange(value: boolean): void;
}) {
  const { Checkbox } = getClient().primitives;
  return <Checkbox {...props} />;
}

export function ManagementTabs<T extends string>({ id, label, items, value, onChange, renderLabel }: {
  id: string; label: string; items: readonly [T, ...T[]]; value: T; onChange(value: T): void; renderLabel(value: T): string;
}) {
  const { SegmentedTabs } = getClient().primitives;
  const option = (value: T) => ({ id: id + "-" + value, panelId: id + "-content", label: renderLabel(value), value });
  return <SegmentedTabs label={label} items={[option(items[0]), ...items.slice(1).map(option)]}
    value={value} onChange={onChange} size="sm" />;
}
