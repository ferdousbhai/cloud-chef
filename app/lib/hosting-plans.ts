/**
 * Shared CloudChef managed hosting tier definitions and quota limits (used by both server enforcement and UI).
 *
 * - `none`: signed-in visitor without an invite or paid plan (can explore, like, follow, comment, and collaborate on
 *   shared projects, but cannot create/host projects in a personal space).
 * - `invited`: friends personally invited by the operator (free, generous limits, all add-ons).
 * - `starter`: $5/mo limited tier (3 projects, 10 deploys/day, static & lightweight apps).
 * - `pro`: $20/mo full tier (20 projects, 60 deploys/day, databases/storage/KV add-ons).
 * - `operator`: platform operator account.
 */
export type HostingPlanTier = 'none' | 'invited' | 'starter' | 'pro' | 'operator';
export type PaidHostingPlan = 'starter' | 'pro';
export type SubscriptionStatus = 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';

export type HostingPlanLimits = {
  tier: HostingPlanTier;
  label: string;
  priceMonthlyUsd: number | null;
  maxProjects: number;
  maxDeploysPerDay: number;
  maxDeploysPerMonth: number;
  maxCollaboratorsPerProject: number;
  allowAddons: boolean;
  canHost: boolean;
};

const PLAN_LIMITS_BY_TIER = {
  none: {
    tier: 'none',
    label: 'Invite-only',
    priceMonthlyUsd: null,
    maxProjects: 0,
    maxDeploysPerDay: 0,
    maxDeploysPerMonth: 0,
    maxCollaboratorsPerProject: 0,
    allowAddons: false,
    canHost: false,
  },
  starter: {
    tier: 'starter',
    label: 'Starter',
    priceMonthlyUsd: 5,
    maxProjects: 3,
    maxDeploysPerDay: 10,
    maxDeploysPerMonth: 100,
    maxCollaboratorsPerProject: 1,
    allowAddons: false,
    canHost: true,
  },
  invited: {
    tier: 'invited',
    label: 'Invited (Free)',
    priceMonthlyUsd: 0,
    maxProjects: 10,
    maxDeploysPerDay: 30,
    maxDeploysPerMonth: 300,
    maxCollaboratorsPerProject: 10,
    allowAddons: true,
    canHost: true,
  },
  pro: {
    tier: 'pro',
    label: 'Pro',
    priceMonthlyUsd: 20,
    maxProjects: 20,
    maxDeploysPerDay: 60,
    maxDeploysPerMonth: 600,
    maxCollaboratorsPerProject: 5,
    allowAddons: true,
    canHost: true,
  },
  operator: {
    tier: 'operator',
    label: 'Operator',
    priceMonthlyUsd: 0,
    maxProjects: 500,
    maxDeploysPerDay: 500,
    maxDeploysPerMonth: 5000,
    maxCollaboratorsPerProject: 100,
    allowAddons: true,
    canHost: true,
  },
} as const satisfies Record<HostingPlanTier, HostingPlanLimits>;

export function limitsForHostingPlan(tier: HostingPlanTier): HostingPlanLimits {
  return PLAN_LIMITS_BY_TIER[tier];
}
