#!/usr/bin/env node
import { createRegistryClient } from './registry-client.js';
import { formatWhereTable } from './where-format.js';

const project = process.argv[2];
if (!project) { console.error('usage: where <project>'); process.exit(1); }

const client = createRegistryClient({
  baseUrl: process.env.BEACON_URL,
  token: process.env.BEACON_TOKEN,
  queuePath: '/dev/null',
  fetchImpl: fetch,
  fs: await import('node:fs'),
});

const { sessions } = await client.getWhere(project);
console.log(formatWhereTable(sessions));
