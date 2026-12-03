/// <reference types="node" />
// Runs baseline jobs sent by scripts/baseline.ts, one at a time.
import { parentPort } from 'node:worker_threads';
import { runJob, type Job } from './lib';

parentPort!.on('message', (job: Job) => {
  try {
    parentPort!.postMessage({ job, result: runJob(job) });
  } catch (e) {
    parentPort!.postMessage({ job, error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
});
