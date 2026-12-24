-- When the admins were told on LINE about this support message. Claimed by the
-- support-notify edge function so one message can never trigger two pushes.
alter table public.support_messages add column if not exists notified_at timestamptz;
grant update (notified_at) on public.support_messages to service_role;
