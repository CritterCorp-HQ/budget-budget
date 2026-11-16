import { api } from "../api.ts";

export type SystemInfo = Awaited<
  ReturnType<Awaited<ReturnType<typeof api.admin.system.$get>>["json"]>
>;

/** Shared by the System page and the update indicator in the header. */
export const systemQueryKey = ["admin", "system"] as const;

export async function fetchSystem(): Promise<SystemInfo> {
  const res = await api.admin.system.$get();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export function updateAvailable(info: SystemInfo | undefined): boolean {
  return info?.updater.kind === "ok" && info.updater.status.available !== null;
}
