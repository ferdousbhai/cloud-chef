export const FUNNEL_ENDPOINT = '/api/t';

export const FUNNEL_EVENT_NAMES = [
  'page_view',
  'scroll_showcase',
  'connect_ai_open',
  'connect_ai_tab',
  'connect_ai_cta',
  'sign_in_click',
  'featured_app_click',
  'plan_click',
  'prompt_copy',
] as const;

export type FunnelEventName = (typeof FUNNEL_EVENT_NAMES)[number];
