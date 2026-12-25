/**
 * The demo seed: covers every claim status, is re-runnable with reset,
 * and the demo token works.
 */

import { describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../src/db/index.js';
import { assistantEvents, claims, expenses, users } from '../../src/db/schema.js';
import { DEMO_EMAILS, receiptPdf, seedDemo } from '../../src/db/seed.js';
import { refreshDemoWeek } from '../../src/db/refresh-demo.js';
import { runWeeklyLoop, type Theme } from '../../src/pulse/weekly.js';
import { createTestOrg, hasTestDb } from '../helpers/fixtures.js';
import { authenticateToken, createToken, revokeToken } from '../../src/domain/tokens.js';
import { getSpendReport } from '../../src/domain/reports.js';

describe('receiptPdf', () => {
  it('produces a PDF whose startxref points at the xref table', () => {
    const pdf = receiptPdf(['Cafe (Mumbai)', 'TOTAL: Rs 100.00']);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdf.toString('latin1');
    const offset = Number(text.slice(text.lastIndexOf('startxref') + 9).trim().split('\n')[0]);
    expect(text.slice(offset, offset + 4)).toBe('xref');
    expect(text).toContain('Cafe \\(Mumbai\\)');
  });
});

describe.skipIf(!hasTestDb)('seedDemo', () => {
  it('creates the demo org with claims in every status, and can be reset', async () => {
    const result = await seedDemo({ reset: true, verbose: false });
    expect(result).not.toBeNull();

    const statuses = await db
      .select({ status: claims.status, n: sql<number>`count(*)::int` })
      .from(claims)
      .where(eq(claims.orgId, result!.orgId))
      .groupBy(claims.status);
    expect(statuses.map((s) => s.status).sort()).toEqual(['approved', 'draft', 'paid', 'partially_approved', 'rejected', 'submitted']);

    const [{ sources }] = await db
      .select({ sources: sql<string[]>`array_agg(distinct ${claims.source})` })
      .from(claims)
      .where(eq(claims.orgId, result!.orgId));
    expect(sources.sort()).toEqual(['claude', 'web']);

    // ~3 months of history for the reports page
    const rows = await getSpendReport(result!.orgId, result!.userIds.admin, {
      from: new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10),
      to: new Date().toISOString().slice(0, 10),
      groupBy: 'month',
    });
    expect(rows.length).toBeGreaterThanOrEqual(3);

    // The demo connector token authenticates as Riya
    const raw = result!.connectorUrl!.split('/mcp/')[1];
    expect((await authenticateToken(raw))?.email).toBe(DEMO_EMAILS.riya);

    // Running again without reset refuses; ifMissing is a no-op
    await expect(seedDemo({ verbose: false })).rejects.toThrow(/already exists/);
    expect(await seedDemo({ ifMissing: true, verbose: false })).toBeNull();

    // A revoked token is not carried over; an active one is
    const extra = await createToken(result!.userIds.manager, 'to revoke');
    await revokeToken(result!.userIds.manager, extra.id);

    // Reset replaces the org but keeps the demo users' active connector tokens,
    // so Claude stays connected: the token now belongs to the recreated Riya
    const again = await seedDemo({ reset: true, verbose: false });
    expect(again!.orgId).not.toBe(result!.orgId);
    expect(again!.connectorUrl).toBeNull(); // Riya kept her token, no new one printed
    const riyaAfter = await authenticateToken(raw);
    expect(riyaAfter?.id).toBe(again!.userIds.riya);
    expect(riyaAfter?.orgId).toBe(again!.orgId);
    expect(await authenticateToken(extra.rawToken)).toBeNull();
    const admins = await db.select().from(users).where(eq(users.email, DEMO_EMAILS.admin));
    expect(admins).toHaveLength(1);
  });

  it('refreshes a stale demo week once, only in the demo org, without deleting anything', async () => {
    const { orgId } = (await seedDemo({ reset: true, verbose: false }))!;
    const other = await createTestOrg('not-demo');
    const count = async (org: string) => {
      const [r] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(assistantEvents)
        .where(eq(assistantEvents.orgId, org));
      return r.n;
    };

    // Fresh seed: nothing to do.
    expect(await refreshDemoWeek()).toEqual({ events: 0, claim: false });

    // A month passes.
    await db
      .update(assistantEvents)
      .set({ createdAt: sql`${assistantEvents.createdAt} - interval '30 days'` })
      .where(eq(assistantEvents.orgId, orgId));
    await db
      .update(expenses)
      .set({ createdAt: sql`${expenses.createdAt} - interval '30 days'`, updatedAt: sql`${expenses.updatedAt} - interval '30 days'` })
      .where(sql`${expenses.claimId} in (select id from claims where org_id = ${orgId})`);
    const before = await count(orgId);

    const r = await refreshDemoWeek();
    expect(r.events).toBeGreaterThan(20);
    expect(r.claim).toBe(true);
    expect(await count(orgId)).toBe(before + r.events); // old rows kept
    expect(await count(other.orgId)).toBe(0);

    // The pulse has its headline theme again, from questions and flagged lines.
    const run = await runWeeklyLoop(orgId);
    const gstin = (run.themes as Theme[]).find((t) => t.passageId === 'policy-gstin')!;
    expect(gstin.questions).toBeGreaterThanOrEqual(5);
    expect(gstin.repeated).toBe(true);
    expect(gstin.flags).toBeGreaterThan(0);

    // Running again adds nothing.
    expect(await refreshDemoWeek()).toEqual({ events: 0, claim: false });
  });
});
