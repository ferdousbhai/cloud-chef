import {
  limitsForHostingPlan,
  type HostingPlanLimits,
  type HostingPlanTier,
  type PaidHostingPlan,
  type SubscriptionStatus,
} from '~/lib/hosting-plans';
import type { PlatformHostingEnv } from './types';

const DAY_MS = 24 * 60 * 60_000;
const MONTH_MS = 30 * DAY_MS;
/** Global 24-hour managed deploy circuit breaker across non-operator accounts to prevent runaway build bills. */
export const PLATFORM_DAILY_DEPLOY_CAP = 500;

type UserHostingUsage = {
  projectCount: number;
  deploysToday: number;
  deploysThisMonth: number;
  requests30d: number;
  storageBytes: number;
  usageMeasuredAt: number | null;
};

type UserHostingSubscription = {
  plan: PaidHostingPlan;
  status: SubscriptionStatus;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: number | null;
  cancelAtPeriodEnd: boolean;
};

export type ResolvedHostingPlan = {
  tier: HostingPlanTier;
  limits: HostingPlanLimits;
  usage: UserHostingUsage;
  invited: boolean;
  isOperator: boolean;
  subscription: UserHostingSubscription | null;
};

export type HostingInviteRecord = {
  email: string;
  note: string | null;
  invitedBy: string | null;
  createdAt: number;
  signedUp: boolean;
  userName: string | null;
  username: string | null;
};

export type HostingGateResult =
  | { allowed: true; plan: ResolvedHostingPlan }
  | { allowed: false; status: 402 | 403 | 429 | 503; code: string; error: string; plan: ResolvedHostingPlan };

/** Whether `userId` is listed in `OPERATOR_USER_IDS`. */
export function isOperatorUser(env: PlatformHostingEnv | undefined, userId: string): boolean {
  const configured = env?.OPERATOR_USER_IDS ?? '';
  return configured
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .includes(userId);
}

type UserEmailRow = { email: string | null };
type InviteHitRow = { hit: number };
type SubscriptionRow = {
  plan: PaidHostingPlan;
  status: SubscriptionStatus;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  current_period_end: number | null;
  cancel_at_period_end: number;
};
type CountRow = { count: number };
type UsageSnapshotRow = { requests_30d: number; storage_bytes: number; measured_at: number };

/**
 * Resolves a signed-in user's effective hosting tier, quota limits, live usage, and Stripe subscription state.
 * Priority: `operator` > active `scale` > active `pro` > `invited` (free friend) > active `starter` > `none`.
 */
export async function resolveUserHostingPlan(
  db: D1Database,
  env: PlatformHostingEnv | undefined,
  userId: string,
  now = Date.now(),
): Promise<ResolvedHostingPlan> {
  const operator = isOperatorUser(env, userId);
  const userRow = await db.prepare('SELECT email FROM "user" WHERE id = ?1').bind(userId).first<UserEmailRow>();
  const normalizedEmail = userRow?.email?.trim().toLowerCase() ?? null;
  const sinceDay = now - DAY_MS;
  const sinceMonth = now - MONTH_MS;

  const [inviteRow, subRow, projectsRow, deploysDayRow, deploysMonthRow, usageRow] = await Promise.all([
    normalizedEmail
      ? db
          .prepare('SELECT 1 AS hit FROM hosting_invites WHERE email = ?1')
          .bind(normalizedEmail)
          .first<InviteHitRow>()
          .catch(() => null)
      : Promise.resolve(null),
    db
      .prepare(
        `SELECT plan, status, stripe_customer_id, stripe_subscription_id, current_period_end, cancel_at_period_end
         FROM hosting_subscriptions WHERE user_id = ?1`,
      )
      .bind(userId)
      .first<SubscriptionRow>()
      .catch(() => null),
    db
      .prepare('SELECT COUNT(*) AS count FROM org_projects WHERE created_by = ?1')
      .bind(userId)
      .first<CountRow>()
      .catch(() => ({ count: 0 })),
    db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM project_deployments AS deployments
         JOIN org_projects AS projects ON projects.id = deployments.project_id
         WHERE projects.created_by = ?1 AND deployments.created_at >= ?2`,
      )
      .bind(userId, sinceDay)
      .first<CountRow>()
      .catch(() => ({ count: 0 })),
    db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM project_deployments AS deployments
         JOIN org_projects AS projects ON projects.id = deployments.project_id
         WHERE projects.created_by = ?1 AND deployments.created_at >= ?2`,
      )
      .bind(userId, sinceMonth)
      .first<CountRow>()
      .catch(() => ({ count: 0 })),
    db
      .prepare('SELECT requests_30d, storage_bytes, measured_at FROM hosting_usage_snapshots WHERE user_id = ?1')
      .bind(userId)
      .first<UsageSnapshotRow>()
      .catch(() => null),
  ]);

  const invited = inviteRow !== null;
  const subscription: UserHostingSubscription | null = subRow
    ? {
        plan: subRow.plan,
        status: subRow.status,
        stripeCustomerId: subRow.stripe_customer_id,
        stripeSubscriptionId: subRow.stripe_subscription_id,
        currentPeriodEnd: subRow.current_period_end,
        cancelAtPeriodEnd: subRow.cancel_at_period_end === 1,
      }
    : null;
  const activePaidPlan =
    subscription && (subscription.status === 'active' || subscription.status === 'trialing') ? subscription.plan : null;

  let tier: HostingPlanTier = 'none';
  if (operator) {
    tier = 'operator';
  } else if (activePaidPlan === 'scale') {
    tier = 'scale';
  } else if (activePaidPlan === 'pro') {
    tier = 'pro';
  } else if (invited) {
    tier = 'invited';
  } else if (activePaidPlan === 'starter') {
    tier = 'starter';
  }

  return {
    tier,
    limits: limitsForHostingPlan(tier),
    usage: {
      projectCount: projectsRow?.count ?? 0,
      deploysToday: deploysDayRow?.count ?? 0,
      deploysThisMonth: deploysMonthRow?.count ?? 0,
      requests30d: usageRow?.requests_30d ?? 0,
      storageBytes: usageRow?.storage_bytes ?? 0,
      usageMeasuredAt: usageRow?.measured_at ?? null,
    },
    invited,
    isOperator: operator,
    subscription,
  };
}

/** Enforces hosting plan access and per-user project count quotas before creating, importing, or remixing a project. */
export async function assertCanCreateProject(
  db: D1Database,
  env: PlatformHostingEnv | undefined,
  userId: string,
): Promise<HostingGateResult> {
  const plan = await resolveUserHostingPlan(db, env, userId);
  if (!plan.limits.canHost) {
    return {
      allowed: false,
      status: 402,
      code: 'hosting_plan_required',
      error: 'Hosting is invite-only or requires a Starter ($5/mo) plan. Open Settings to check plans.',
      plan,
    };
  }
  if (plan.usage.projectCount >= plan.limits.maxProjects) {
    return {
      allowed: false,
      status: 403,
      code: 'project_quota_exceeded',
      error: `Your ${plan.limits.label} plan includes up to ${plan.limits.maxProjects} projects. Upgrade in Settings or delete an existing project.`,
      plan,
    };
  }
  return { allowed: true, plan };
}

/** Enforces hosting plan access, 24h & 30d deploy quotas, and the platform-wide daily deploy circuit breaker. */
export async function assertCanDeployProject(
  db: D1Database,
  env: PlatformHostingEnv | undefined,
  projectOwnerUserId: string,
  now = Date.now(),
): Promise<HostingGateResult> {
  const plan = await resolveUserHostingPlan(db, env, projectOwnerUserId, now);
  if (!plan.limits.canHost) {
    return {
      allowed: false,
      status: 402,
      code: 'hosting_plan_required',
      error: 'An invite or active Starter ($5/mo) plan is required to publish live apps.',
      plan,
    };
  }
  if (plan.usage.deploysToday >= plan.limits.maxDeploysPerDay) {
    return {
      allowed: false,
      status: 429,
      code: 'deploy_quota_exceeded',
      error: `Daily publish limit reached (${plan.limits.maxDeploysPerDay}/day on ${plan.limits.label}). Try again tomorrow or upgrade in Settings.`,
      plan,
    };
  }
  if (plan.usage.deploysThisMonth >= plan.limits.maxDeploysPerMonth) {
    return {
      allowed: false,
      status: 429,
      code: 'monthly_deploy_quota_exceeded',
      error: `Monthly publish limit reached (${plan.limits.maxDeploysPerMonth}/30 days on ${plan.limits.label}). Upgrade in Settings or contact support for higher volume.`,
      plan,
    };
  }
  if (!plan.isOperator) {
    const platformDay = await db
      .prepare('SELECT COUNT(*) AS count FROM project_deployments WHERE created_at >= ?1')
      .bind(now - DAY_MS)
      .first<CountRow>()
      .catch(() => ({ count: 0 }));
    if ((platformDay?.count ?? 0) >= PLATFORM_DAILY_DEPLOY_CAP) {
      return {
        allowed: false,
        status: 503,
        code: 'platform_deploy_cap_reached',
        error: 'Publishing is temporarily paused due to high traffic. Try again shortly.',
        plan,
      };
    }
  }
  return { allowed: true, plan };
}

/** Enforces per-project collaborator caps based on the project owner's hosting plan. */
export async function assertCanAddCollaborator(
  db: D1Database,
  env: PlatformHostingEnv | undefined,
  projectId: string,
  fallbackOwnerUserId: string,
  now = Date.now(),
): Promise<HostingGateResult> {
  const ownerRow = await db
    .prepare('SELECT created_by FROM org_projects WHERE id = ?1')
    .bind(projectId)
    .first<{ created_by: string | null }>();
  const plan = await resolveUserHostingPlan(db, env, ownerRow?.created_by ?? fallbackOwnerUserId, now);
  if (plan.limits.maxCollaboratorsPerProject <= 0) {
    return {
      allowed: false,
      status: 402,
      code: 'hosting_plan_required',
      error: 'An active hosting plan is required to invite collaborators.',
      plan,
    };
  }
  const [membersRow, invitesRow] = await Promise.all([
    db
      .prepare('SELECT COUNT(*) AS count FROM org_project_access WHERE project_id = ?1')
      .bind(projectId)
      .first<CountRow>()
      .catch(() => ({ count: 0 })),
    db
      .prepare('SELECT COUNT(*) AS count FROM project_invitations WHERE project_id = ?1 AND expires_at > ?2')
      .bind(projectId, now)
      .first<CountRow>()
      .catch(() => ({ count: 0 })),
  ]);
  const total = (membersRow?.count ?? 0) + (invitesRow?.count ?? 0);
  if (total >= plan.limits.maxCollaboratorsPerProject) {
    return {
      allowed: false,
      status: 403,
      code: 'collaborator_quota_exceeded',
      error: `Your ${plan.limits.label} plan includes up to ${plan.limits.maxCollaboratorsPerProject} ${plan.limits.maxCollaboratorsPerProject === 1 ? 'collaborator' : 'collaborators'} per project. Upgrade in Settings to add more.`,
      plan,
    };
  }
  return { allowed: true, plan };
}

type InviteListRow = {
  email: string;
  note: string | null;
  invited_by: string | null;
  created_at: number;
  user_name: string | null;
  username: string | null;
};

/** Lists all operator-invited emails along with whether each person has already signed in. */
export async function listHostingInvites(db: D1Database): Promise<HostingInviteRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT invites.email, invites.note, invites.invited_by, invites.created_at,
              people.name AS user_name, people.username
       FROM hosting_invites AS invites
       LEFT JOIN "user" AS people ON LOWER(people.email) = invites.email
       ORDER BY invites.created_at DESC, invites.email ASC
       LIMIT 200`,
    )
    .all<InviteListRow>();
  return results.map((row) => ({
    email: row.email,
    note: row.note,
    invitedBy: row.invited_by,
    createdAt: row.created_at,
    signedUp: row.user_name !== null,
    userName: row.user_name,
    username: row.username,
  }));
}

/** Adds or updates an invited email address and returns the matching existing user id, if they already have an account. */
export async function addHostingInvite(
  db: D1Database,
  args: { email: string; note?: string | null; invitedBy: string },
): Promise<{ email: string; existingUserId: string | null }> {
  const email = args.email.trim().toLowerCase();
  const note = args.note?.trim().slice(0, 120) || null;
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO hosting_invites (email, note, invited_by, created_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(email) DO UPDATE SET note = COALESCE(excluded.note, hosting_invites.note)`,
    )
    .bind(email, note, args.invitedBy, now)
    .run();
  const existing = await db
    .prepare('SELECT id FROM "user" WHERE LOWER(email) = ?1 LIMIT 1')
    .bind(email)
    .first<{ id: string }>();
  return { email, existingUserId: existing?.id ?? null };
}

/** Removes an email address from the free invited-friends allowlist. */
export async function removeHostingInvite(db: D1Database, email: string): Promise<boolean> {
  const normalized = email.trim().toLowerCase();
  const result = await db.prepare('DELETE FROM hosting_invites WHERE email = ?1').bind(normalized).run();
  return (result.meta.changes ?? 0) > 0;
}

/** Upserts Stripe subscription state for a user from a verified Stripe webhook or checkout completion. */
export async function upsertHostingSubscription(
  db: D1Database,
  args: {
    userId: string;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    plan: PaidHostingPlan;
    status: SubscriptionStatus;
    currentPeriodEnd: number | null;
    cancelAtPeriodEnd: boolean;
  },
): Promise<void> {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO hosting_subscriptions (
         user_id, stripe_customer_id, stripe_subscription_id, plan, status,
         current_period_end, cancel_at_period_end, created_at, updated_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)
       ON CONFLICT(user_id) DO UPDATE SET
         stripe_customer_id = COALESCE(excluded.stripe_customer_id, hosting_subscriptions.stripe_customer_id),
         stripe_subscription_id = COALESCE(excluded.stripe_subscription_id, hosting_subscriptions.stripe_subscription_id),
         plan = excluded.plan,
         status = excluded.status,
         current_period_end = COALESCE(excluded.current_period_end, hosting_subscriptions.current_period_end),
         cancel_at_period_end = excluded.cancel_at_period_end,
         updated_at = excluded.updated_at`,
    )
    .bind(
      args.userId,
      args.stripeCustomerId,
      args.stripeSubscriptionId,
      args.plan,
      args.status,
      args.currentPeriodEnd,
      args.cancelAtPeriodEnd ? 1 : 0,
      now,
    )
    .run();
}

export async function findSubscriptionUserByStripeIds(
  db: D1Database,
  args: { customerId: string | null; subscriptionId: string | null },
): Promise<{ userId: string; plan: PaidHostingPlan; status: SubscriptionStatus } | null> {
  if (args.subscriptionId) {
    const bySub = await db
      .prepare('SELECT user_id, plan, status FROM hosting_subscriptions WHERE stripe_subscription_id = ?1 LIMIT 1')
      .bind(args.subscriptionId)
      .first<{ user_id: string; plan: PaidHostingPlan; status: SubscriptionStatus }>();
    if (bySub) {
      return { userId: bySub.user_id, plan: bySub.plan, status: bySub.status };
    }
  }
  if (args.customerId) {
    const byCust = await db
      .prepare('SELECT user_id, plan, status FROM hosting_subscriptions WHERE stripe_customer_id = ?1 LIMIT 1')
      .bind(args.customerId)
      .first<{ user_id: string; plan: PaidHostingPlan; status: SubscriptionStatus }>();
    if (byCust) {
      return { userId: byCust.user_id, plan: byCust.plan, status: byCust.status };
    }
  }
  return null;
}
