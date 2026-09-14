#!/usr/bin/env node
/* global console, process */
/* eslint-disable no-console */
/**
 * Generate a SLSA Level 1 provenance predicate for the API container image.
 *
 * Reads GitLab CI environment variables when available; falls back to generic
 * values in local/test runs. The output is suitable for `cosign attest
 * --predicate provenance.json --type slsaprovenance <image>`.
 */

import { writeFileSync } from 'fs';

const now = new Date().toISOString();

const projectUrl =
  process.env.CI_PROJECT_URL || 'https://github.com/bozsikarmand/homelab-orchestrator';
const commitSha = process.env.CI_COMMIT_SHA || 'unknown';
const pipelineId = process.env.CI_PIPELINE_ID || 'local';
const jobId = process.env.CI_JOB_ID || 'local';
const ref = process.env.CI_COMMIT_REF_NAME || 'main';
const runnerId = process.env.CI_RUNNER_ID || 'unknown';

const predicate = {
  buildType: 'https://slsa.dev/github-actions@v1', // Generic CI runner type
  builder: {
    id: `gitlab-runner:${runnerId}`,
  },
  invocation: {
    configSource: {
      uri: `${projectUrl}/-/tree/${ref}`,
      digest: {
        sha1: commitSha,
      },
      entryPoint: '.gitlab-ci.yml',
    },
    parameters: {},
    environment: {
      CI_PIPELINE_ID: pipelineId,
      CI_JOB_ID: jobId,
      CI_COMMIT_REF_NAME: ref,
    },
  },
  buildConfig: {},
  metadata: {
    buildInvocationId: `${pipelineId}-${jobId}`,
    buildStartedOn: now,
    buildFinishedOn: now,
    completeness: {
      parameters: false,
      environment: false,
      materials: false,
    },
    reproducible: false,
  },
  materials: [
    {
      uri: projectUrl,
      digest: {
        sha1: commitSha,
      },
    },
  ],
};

const statement = {
  _type: 'https://in-toto.io/Statement/v1',
  subject: [],
  // The predicate layout below (top-level builder/invocation/materials) is
  // SLSA Provenance v0.2. Declaring v1 makes cosign validate against the v1
  // schema, where builder lives under runDetails and the attest fails with
  // "required field builder missing".
  predicateType: 'https://slsa.dev/provenance/v0.2',
  predicate,
};

const outputPath = process.argv[2] || 'provenance.json';
writeFileSync(outputPath, JSON.stringify(statement, null, 2));
console.log(`Wrote SLSA provenance predicate to ${outputPath}`);
