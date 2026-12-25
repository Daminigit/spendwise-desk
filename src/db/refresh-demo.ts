/**
 * src/db/refresh-demo.ts
 *
 * Keeps the public demo usable. The seed's questions are dated around the day
 * the demo org was created, and the weekly loop only reads the last 7 days, so
 * a few weeks later the pulse would be empty. When SEED_DEMO=true the server
 * checks at start and every 6 hours, and adds a fresh synthetic week if the
 * demo org has run dry.
 *
 * Only the Acme demo org is ever touched, and rows are only added: earlier
 * weekly runs keep the event and expense ids they trace to.
 */

import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from './index.js';
import { assistantEvents, claims, expenses, users } from './schema.js';
import { DEMO_EMAILS } from './seed.js';
import { seedAssistantEvents, seedRecentClaim } from './seed-assistant.js';
import { logError } from '../log.js';

/** Below this many demo questions in 7 days, no theme can reach "asked 5+ times". */
export const MIN_RECENT_QUESTIONS = 5;
const DAY = 86_400_000;

export interface RefreshResult {
  events: number;
  claim: boolean;
}

export async function refreshDemoWeek(now = new Date()): Promise<RefreshResult> {
  const none: RefreshResult = { events: 0, claim: false };
  const [admin] = await db.select({ orgId: users.orgId }).from(users).where(eq(users.email, DEMO_EMAILS.admin));
  if (!admin) return none;
  const { orgId } = admin;

  const members = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.orgId, orgId));
  const id = (email: string) => members.find((m) => m.email === email)?.id;
  const riya = id(DEMO_EMAILS.riya);
  const arjun = id(DEMO_EMAILS.arjun);
  const manager = id(DEMO_EMAILS.manager);
  if (!riya || !arjun || !manager) return none;

  const since = new Date(now.getTime() - 7 * DAY);
  const [recent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(assistantEvents)
    .where(
      and(
        eq(assistantEvents.orgId, orgId),
        eq(assistantEvents.intent, 'policy_question'),
        gte(assistantEvents.createdAt, since),
        sql`${assistantEvents.meta}::jsonb ->> 'demo' = 'true'`,
      ),
    );
  if (recent.n >= MIN_RECENT_QUESTIONS) return none;

  const events = await seedAssistantEvents(orgId, [riya, arjun, riya, manager]);

  // The matching flagged claim, unless this week already has flagged lines.
  const [flagged] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(expenses)
    .innerJoin(claims, eq(expenses.claimId, claims.id))
    .where(and(eq(claims.orgId, orgId), gte(expenses.createdAt, since), sql`json_array_length(${expenses.flags}) > 0`));
  if (flagged.n > 0) return { events, claim: false };

  const day = now.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  await seedRecentClaim(orgId, arjun, `Hyderabad vendor visit, ${day}`);
  return { events, claim: true };
}

/** Runs only when SEED_DEMO=true. A failure is logged and never stops the server. */
export function startDemoRefresh(): void {
  if (process.env.SEED_DEMO !== 'true') return;
  const tick = () =>
    refreshDemoWeek()
      .then((r) => {
        if (r.events) console.log(`Demo week refreshed: ${r.events} events${r.claim ? ' and a flagged claim' : ''}.`);
      })
      .catch((err) => logError('[demo:refresh]', err));
  void tick();
  setInterval(tick, 6 * 60 * 60 * 1000).unref();
}
