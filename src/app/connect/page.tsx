import { and, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { Suspense } from "react";
import { peekConnectToken } from "@/lib/calendar/connect-tokens";
import { getDb } from "@/lib/db/client";
import { googleConnections, users } from "@/lib/db/schema";
import { maskPhoneForDisplay } from "@/lib/whatsapp/allowlist";

export const metadata: Metadata = {
  title: "Connect Google Calendar · Nexus",
  // The page URL carries the connect token: keep it out of Referer headers and indexes.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const buttonStyle = {
  display: "inline-block",
  padding: "12px 20px",
  background: "#1a73e8",
  color: "#fff",
  borderRadius: 6,
  textDecoration: "none",
  fontWeight: 600,
} as const;

async function ConnectBody({ searchParams }: { searchParams: SearchParams }) {
  const { t } = await searchParams;
  const token = typeof t === "string" ? t : null;
  const userId = token ? await peekConnectToken(token) : null;
  if (!token || !userId) {
    return <p>This link expired. Send &apos;connect calendar&apos; on WhatsApp again.</p>;
  }

  const db = getDb();
  const [[user], [conn]] = await Promise.all([
    db.select({ waId: users.waId }).from(users).where(eq(users.id, userId)).limit(1),
    db
      .select({ email: googleConnections.googleEmail })
      .from(googleConnections)
      .where(and(eq(googleConnections.userId, userId), eq(googleConnections.status, "active")))
      .limit(1),
  ]);
  if (!user) return <p>This link expired. Send &apos;connect calendar&apos; on WhatsApp again.</p>;

  return (
    <>
      <p>Connect Google Calendar for {maskPhoneForDisplay(user.waId)}</p>
      {conn && <p>Currently connected: {conn.email ?? "(unknown email)"}</p>}
      <p>
        {/* Plain <a>, not <Link>: this is a full navigation to a route handler that redirects to Google. */}
        <a href={`/api/google/start?t=${encodeURIComponent(token)}`} style={buttonStyle}>
          Connect Google Calendar
        </a>
      </p>
    </>
  );
}

export default function ConnectPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 480, margin: "48px auto", padding: "0 16px" }}>
      <h1 style={{ fontSize: 22 }}>Nexus</h1>
      <Suspense fallback={<p>Loading…</p>}>
        <ConnectBody searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
