// The in-tab bots' engine (engine-api.ts), loaded with the first challenge as a chunk of
// its own. None is in this build yet: every challenge to a bot is declined.

import type { BotEngine } from './engine-api';

export const loadBotEngine = (): Promise<BotEngine> => Promise.reject(new Error('no bot engine in this build'));
