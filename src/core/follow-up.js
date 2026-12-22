export const DEFAULT_FOLLOW_UP = "Hi @{{author_username}}, I've left some feedback for your consideration. Kindly review it when you have a chance. Thank you for your contribution!";
export const FOLLOW_UP_MAX = 1000;
// GitLab usernames. Anything else is never placed after an "@".
export const USERNAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,254}$/;

export const renderFollowUp = (template, author) => String(template).replaceAll('{{author_username}}', () => (USERNAME.test(author ?? '') ? author : ''));
