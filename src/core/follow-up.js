// The default up to 1.4.0, when the follow-up was a GitLab comment. A saved copy of it becomes the new default.
export const LEGACY_FOLLOW_UP = "Hi @{{author_username}}, I've left some feedback for your consideration. Kindly review it when you have a chance. Thank you for your contribution!";
export const DEFAULT_FOLLOW_UP = "Hi {{owner}}, I've left some friendly feedback on your MR. Kindly review it when you have a chance. Thank you!";
export const FOLLOW_UP_MAX = 1000;
export const SLACK_USER = /^[UW][A-Z0-9]{6,}$/;
export const SLACK_CHANNEL = /^[CGD][A-Z0-9]{8,}$/;
export const SLACK_TS = /^\d{1,12}\.\d{1,9}$/;

// {{author_username}} is the placeholder from 1.4.0; saved templates that use it keep working.
export const renderFollowUp = (template, mention) => String(template).replace(/\{\{owner\}\}|@?\{\{author_username\}\}/g, () => mention);

// The Slack thread a merge request link was found in, or null when either part is not a Slack id.
export const slackThread = (v) => (SLACK_CHANNEL.test(v?.channelId ?? '') && SLACK_TS.test(v?.threadTs ?? '') ? { channelId: v.channelId, threadTs: v.threadTs } : null);
