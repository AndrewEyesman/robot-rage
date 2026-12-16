// The in-tab bots' engine (engine-api.ts), loaded with the first challenge as a chunk of
// its own: the former bot worker's code (worker/).

import type { BotEngine } from './engine-api';

export const loadBotEngine = (): Promise<BotEngine> => import('./worker').then((m) => m.engine);
