import type { Metadata } from "next";
import { Suspense } from "react";
import type { ConnectStatus } from "@/lib/calendar/oauth";

export const metadata: Metadata = {
  title: "Google Calendar · Nexus",
  robots: { index: false, follow: false },
};

const MESSAGES: Record<ConnectStatus, string> = {
  connected: "Google Calendar is connected. Nexus will confirm on WhatsApp.",
  cancelled: "You cancelled, so nothing was connected. Send 'connect calendar' on WhatsApp to try again.",
  missing_scope:
    "Calendar access wasn't granted. Send 'connect calendar' on WhatsApp again and leave the calendar checkbox ticked.",
  expired: "This link expired or was already used. Send 'connect calendar' on WhatsApp for a new one.",
  error: "Something went wrong connecting Google Calendar. Send 'connect calendar' on WhatsApp to try again.",
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

async function StatusMessage({ searchParams }: { searchParams: SearchParams }) {
  const { status } = await searchParams;
  const key = typeof status === "string" && Object.hasOwn(MESSAGES, status) ? (status as ConnectStatus) : "error";
  return <p>{MESSAGES[key]}</p>;
}

export default function DonePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 480, margin: "48px auto", padding: "0 16px" }}>
      <h1 style={{ fontSize: 22 }}>Nexus</h1>
      <Suspense fallback={null}>
        <StatusMessage searchParams={searchParams} />
      </Suspense>
      <p>You can close this tab.</p>
    </main>
  );
}
