#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createClaude } from './claude.mjs';
import { createGlab } from './glab.mjs';
import { serve } from './mcp.mjs';
import { createMrs } from './mrs.mjs';
import { createPublisher } from './publish.mjs';
import { createReviewRunner } from './review.mjs';
import { discoverSkills } from './skills-fs.mjs';
import { createStore } from './store.mjs';
import { createTools } from './tools.mjs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const store = createStore();
const glab = createGlab({ getHost: () => store.getConfig().gitlabHost });
const claude = createClaude();
const mrs = createMrs({ glab, store });
const review = createReviewRunner({ store, glab, claude, mrs, discover: discoverSkills });
const publisher = createPublisher({ store, glab, mrs });

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(sig, () => { review.stop(); process.exit(0); });
process.stdin.once('end', () => review.stop());

serve(createTools({ version: VERSION, store, glab, claude, mrs, review, publisher, discover: discoverSkills }), { name: 'cra-bridge', version: VERSION });
