import { headers } from "next/headers";
import { requireSession } from "@/lib/dal";
import { parseConnectResult, redirectUriFor } from "@/lib/instagram-login";
import { SettingsView } from "./settings-view";

type Props = { searchParams: Promise<{ instagram?: string | string[] }> };

export default async function SettingsPage({ searchParams }: Props) {
  await requireSession();
  const result = parseConnectResult((await searchParams).instagram);
  const redirectUri = redirectUriFor((await headers()).get("host"));
  return <SettingsView connectResult={result} redirectUri={redirectUri} />;
}
