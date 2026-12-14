import { describe, expect, it } from 'vitest';
import { controlPlaneDatabase } from '~/test/control-plane-d1';
import {
  addHostingInvite,
  assertCanAddCollaborator,
  assertCanCreateProject,
  assertCanDeployProject,
  listHostingInvites,
  PLATFORM_DAILY_DEPLOY_CAP,
  removeHostingInvite,
  resolveUserHostingPlan,
  upsertHostingSubscription,
} from './plans';

function seedUsers() {
  const { database, db } = controlPlaneDatabase();
  database.exec(`
    INSERT INTO "user" (id, name, email, username, emailVerified, createdAt, updatedAt) VALUES
      ('op', 'Operator', 'op@cloudchef.build', 'op', 1, 1, 1),
      ('friend', 'Friend', 'Friend@Example.com', 'friend', 1, 1, 1),
      ('starter', 'Starter', 'starter@example.com', 'starter', 1, 1, 1),
      ('pro', 'Pro', 'pro@example.com', 'pro', 1, 1, 1),
      ('scale', 'Scale', 'scale@example.com', 'scale', 1, 1, 1),
      ('stranger', 'Stranger', 'stranger@example.com', 'stranger', 1, 1, 1);
    INSERT INTO organizations (id, name, personal_user_id, created_at, updated_at) VALUES
      ('org-friend', 'Friend', 'friend', 1, 1),
      ('org-starter', 'Starter', 'starter', 1, 1),
      ('org-pro', 'Pro', 'pro', 1, 1),
      ('org-scale', 'Scale', 'scale', 1, 1);
    INSERT INTO cloudflare_connections (id, org_id, account_id, account_name, status, connected_at, created_at, updated_at, connection_generation) VALUES
      ('conn-friend', 'org-friend', 'acct', 'Managed', 'active', 1, 1, 1, 1),
      ('conn-starter', 'org-starter', 'acct', 'Managed', 'active', 1, 1, 1, 1),
      ('conn-pro', 'org-pro', 'acct', 'Managed', 'active', 1, 1, 1, 1),
      ('conn-scale', 'org-scale', 'acct', 'Managed', 'active', 1, 1, 1, 1);
  `);
  return { database, db };
}

describe('hosting plans, invite allowlist, and quotas', () => {
  it('resolves tier priority as operator > scale > pro > invited > starter > none', async () => {
    const { db } = seedUsers();
    const env = { OPERATOR_USER_IDS: 'op' };

    await addHostingInvite(db, { email: 'friend@example.com', note: 'Close friend', invitedBy: 'op' });
    await upsertHostingSubscription(db, {
      userId: 'starter',
      stripeCustomerId: 'cus_starter',
      stripeSubscriptionId: 'sub_starter',
      plan: 'starter',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    await upsertHostingSubscription(db, {
      userId: 'pro',
      stripeCustomerId: 'cus_pro',
      stripeSubscriptionId: 'sub_pro',
      plan: 'pro',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    await upsertHostingSubscription(db, {
      userId: 'scale',
      stripeCustomerId: 'cus_scale',
      stripeSubscriptionId: 'sub_scale',
      plan: 'scale',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });

    expect((await resolveUserHostingPlan(db, env, 'op')).tier).toBe('operator');
    const scalePlan = await resolveUserHostingPlan(db, env, 'scale');
    expect(scalePlan.tier).toBe('scale');
    expect(scalePlan.limits).toMatchObject({
      priceMonthlyUsd: 50,
      maxProjects: 50,
      maxDeploysPerDay: 150,
      maxDeploysPerMonth: 1500,
      maxCollaboratorsPerProject: 15,
      includedRequestsPerMonth: 50_000_000,
      includedStorageGb: 25,
      allowAddons: true,
    });
    expect((await resolveUserHostingPlan(db, env, 'pro')).tier).toBe('pro');
    expect((await resolveUserHostingPlan(db, env, 'friend')).tier).toBe('invited');
    expect((await resolveUserHostingPlan(db, env, 'starter')).tier).toBe('starter');
    expect((await resolveUserHostingPlan(db, env, 'stranger')).tier).toBe('none');

    // Invited friend who upgrades to Pro gets Pro tier (20 projects vs 10).
    await upsertHostingSubscription(db, {
      userId: 'friend',
      stripeCustomerId: 'cus_friend',
      stripeSubscriptionId: 'sub_friend',
      plan: 'pro',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    expect((await resolveUserHostingPlan(db, env, 'friend')).tier).toBe('pro');

    // Canceled or past-due Starter falls back to none.
    await upsertHostingSubscription(db, {
      userId: 'starter',
      stripeCustomerId: 'cus_starter',
      stripeSubscriptionId: 'sub_starter',
      plan: 'starter',
      status: 'past_due',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    expect((await resolveUserHostingPlan(db, env, 'starter')).tier).toBe('none');
  });

  it('enforces project count quotas per plan and blocks uninvited users with 402', async () => {
    const { database, db } = seedUsers();
    const env = { OPERATOR_USER_IDS: 'op' };

    const strangerCheck = await assertCanCreateProject(db, env, 'stranger');
    expect(strangerCheck).toMatchObject({ allowed: false, status: 402, code: 'hosting_plan_required' });

    await upsertHostingSubscription(db, {
      userId: 'starter',
      stripeCustomerId: 'cus_s',
      stripeSubscriptionId: 'sub_s',
      plan: 'starter',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    expect((await assertCanCreateProject(db, env, 'starter')).allowed).toBe(true);

    // Fill Starter's 3-project limit.
    for (let index = 1; index <= 3; index += 1) {
      database
        .prepare(
          `INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, created_by, created_at)
           VALUES (?, 'conn-starter', ?, ?, ?, 'zip', 'starter', ?)`,
        )
        .run(`proj-s-${index}`, `App ${index}`, `app-${index}`, `t-proj-s-${index}`, index);
    }
    const capped = await assertCanCreateProject(db, env, 'starter');
    expect(capped).toMatchObject({ allowed: false, status: 403, code: 'project_quota_exceeded' });
  });

  it('enforces 24h deploy quotas and add-on entitlements per plan', async () => {
    const { database, db } = seedUsers();
    const env = { OPERATOR_USER_IDS: 'op' };
    await addHostingInvite(db, { email: 'friend@example.com', invitedBy: 'op' });
    await upsertHostingSubscription(db, {
      userId: 'starter',
      stripeCustomerId: 'cus_s',
      stripeSubscriptionId: 'sub_s',
      plan: 'starter',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    database.exec(`
      INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, created_by, created_at)
        VALUES ('p-starter', 'conn-starter', 'Demo', 'demo', 't-p-starter', 'zip', 'starter', 1);
    `);

    const friendGate = await assertCanDeployProject(db, env, 'friend');
    expect(friendGate.allowed).toBe(true);
    expect(friendGate.plan.limits.allowAddons).toBe(true);

    const now = Date.now();
    // Deploys older than 24h do not count toward today's quota.
    database
      .prepare(
        `INSERT INTO project_deployments (id, project_id, branch, commit_sha, kind, state, attempt, claimed_by, created_at, updated_at)
         VALUES ('old-deploy', 'p-starter', 'main', ?, 'production', 'succeeded', 1, 'starter', ?, ?)`,
      )
      .run('a'.repeat(40), now - 30 * 60 * 60_000, now - 30 * 60 * 60_000);

    const beforeCap = await assertCanDeployProject(db, env, 'starter');
    expect(beforeCap.allowed).toBe(true);
    expect(beforeCap.plan.limits.allowAddons).toBe(false);
    expect(beforeCap.plan.usage.deploysToday).toBe(0);

    for (let index = 1; index <= 10; index += 1) {
      database
        .prepare(
          `INSERT INTO project_deployments (id, project_id, branch, commit_sha, kind, state, attempt, claimed_by, created_at, updated_at)
           VALUES (?, 'p-starter', 'main', ?, 'production', 'succeeded', 1, 'starter', ?, ?)`,
        )
        .run(`dep-${index}`, String(index).padStart(40, '0'), now - index * 1000, now - index * 1000);
    }
    const capped = await assertCanDeployProject(db, env, 'starter');
    expect(capped).toMatchObject({ allowed: false, status: 429, code: 'deploy_quota_exceeded' });
  });

  it('normalizes invite emails case-insensitively and joins signed-up user details', async () => {
    const { db } = seedUsers();
    const addedExisting = await addHostingInvite(db, {
      email: '  FRIEND@EXAMPLE.COM ',
      note: 'Sara',
      invitedBy: 'op',
    });
    expect(addedExisting).toEqual({ email: 'friend@example.com', existingUserId: 'friend' });

    const addedPending = await addHostingInvite(db, {
      email: 'newpal@example.com',
      note: 'Not signed up yet',
      invitedBy: 'op',
    });
    expect(addedPending).toEqual({ email: 'newpal@example.com', existingUserId: null });

    const listed = await listHostingInvites(db);
    expect(listed).toHaveLength(2);
    expect(listed.find((entry) => entry.email === 'friend@example.com')).toMatchObject({
      signedUp: true,
      userName: 'Friend',
      username: 'friend',
      note: 'Sara',
    });
    expect(listed.find((entry) => entry.email === 'newpal@example.com')).toMatchObject({
      signedUp: false,
      userName: null,
      username: null,
    });

    await removeHostingInvite(db, 'FRIEND@EXAMPLE.COM');
    expect((await listHostingInvites(db)).map((entry) => entry.email)).toEqual(['newpal@example.com']);
  });

  it('enforces monthly deploy caps, global platform deploy circuit breaker, and per-project collaborator caps', async () => {
    const { database, db } = seedUsers();
    const env = { OPERATOR_USER_IDS: 'op' };
    await upsertHostingSubscription(db, {
      userId: 'starter',
      stripeCustomerId: 'cus_s',
      stripeSubscriptionId: 'sub_s',
      plan: 'starter',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    database.exec(`
      INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, created_by, created_at)
        VALUES ('p-starter', 'conn-starter', 'Demo', 'demo', 't-p-starter', 'zip', 'starter', 1);
    `);

    const now = Date.now();
    // 100 deploys spread over the past 15 days (under 10/day, at 100/month cap) triggers monthly limit.
    const insertDeploy = database.prepare(
      `INSERT INTO project_deployments (id, project_id, branch, commit_sha, kind, state, attempt, claimed_by, created_at, updated_at)
       VALUES (?, 'p-starter', 'main', ?, 'production', 'succeeded', 1, 'starter', ?, ?)`,
    );
    for (let index = 1; index <= 100; index += 1) {
      const at = now - (2 + (index % 15)) * 24 * 60 * 60_000;
      insertDeploy.run(`m-${index}`, String(index).padStart(40, '0'), at, at);
    }
    expect(await assertCanDeployProject(db, env, 'starter', now)).toMatchObject({
      allowed: false,
      status: 429,
      code: 'monthly_deploy_quota_exceeded',
    });

    // Global 24h platform circuit breaker blocks non-operators while operator still passes.
    await upsertHostingSubscription(db, {
      userId: 'pro',
      stripeCustomerId: 'cus_p',
      stripeSubscriptionId: 'sub_p',
      plan: 'pro',
      status: 'active',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
    });
    database.exec(`
      INSERT INTO org_projects (id, connection_id, name, slug, artifact_repo, created_from, created_by, created_at)
        VALUES ('p-pro', 'conn-pro', 'Pro App', 'pro-app', 't-p-pro', 'zip', 'pro', 1);
    `);
    for (let index = 1; index <= PLATFORM_DAILY_DEPLOY_CAP; index += 1) {
      const at = now - 60_000;
      insertDeploy.run(`g-${index}`, String(index + 1000).padStart(40, '0'), at, at);
    }
    expect(await assertCanDeployProject(db, env, 'pro', now)).toMatchObject({
      allowed: false,
      status: 503,
      code: 'platform_deploy_cap_reached',
    });
    expect((await assertCanDeployProject(db, env, 'op', now)).allowed).toBe(true);

    // Collaborator cap: Starter gets 1 collaborator per project; adding a second is blocked with 403.
    expect((await assertCanAddCollaborator(db, env, 'p-starter', 'starter', now)).allowed).toBe(true);
    database.exec(`
      INSERT INTO org_project_access (project_id, user_id, role, granted_at)
        VALUES ('p-starter', 'friend', 'edit', 1);
    `);
    expect(await assertCanAddCollaborator(db, env, 'p-starter', 'starter', now)).toMatchObject({
      allowed: false,
      status: 403,
      code: 'collaborator_quota_exceeded',
    });
  });
});
