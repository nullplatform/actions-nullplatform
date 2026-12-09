// Self-hosted Renovate config. Runs from .github/workflows/renovate.yml with the
// renovate-app-nullplatform App token: the repos it processes are exactly the ones the App is
// installed on, so the App installation is both the scope and the write boundary.
//
// Why Renovate and not the in-house resolver it replaces: that resolver hardcoded
// one download URL pattern per tool, one ARG naming convention, and a code-search
// based discovery that misses files. Each was a way for a Monday to pass with no
// PR and no one noticing. Renovate maintains the datasources, handles every
// naming variation we declare, and has been doing exactly this for years.
//
// What stays ours is the policy: which ARGs map to which upstream, and how far a
// bump may go. No tool can infer that Helm 4 is breaking or that kubectl must
// stay within one minor of the clusters.

const DOCKERFILES = ['/(^|/)Dockerfile[^/]*$/'];

// ARG <TOOL>_VERSION=<version>. The leading "v" stays outside the capture group
// so a repo that pins "v3.22.0" keeps its prefix after the bump.
const arg = (name, depName) => ({
  customType: 'regex',
  managerFilePatterns: DOCKERFILES,
  matchStrings: [`ARG ${name}_VERSION=v?(?<currentValue>[0-9][0-9.]*)`],
  depNameTemplate: depName,
  datasourceTemplate: 'github-releases',
  extractVersionTemplate: '^v?(?<version>.*)$',
});

module.exports = {
  platform: 'github',
  autodiscover: true,
  // Only the repos we maintain images/pins for: every scopes-*/services-* (new ones included) plus a fixed set.
  // The App may be installed org-wide; this list is what actually gets processed.
  autodiscoverFilter: [
    'nullplatform/services-*',
    'nullplatform/scopes-*',
    'nullplatform/actions-nullplatform',
    'nullplatform/customers-aws-image',
    'nullplatform/controlplane-agent',
    'nullplatform/cli',
    'nullplatform/performance-prometheus',
    'nullplatform/traffic-kong-gateway-base-image',
    'nullplatform/k8s-tools',
  ],
  onboarding: false,
  requireConfig: 'optional',
  // The only commands a repo-level postUpgradeTasks may run: customers-aws-image bumps its image tag when the
  // base moves; the services that pin the tofu tarballs' SHA-256 beside TOFU_VERSION rewrite those pins in
  // the same commit (without it every tofu PR failed its build on sha256sum: gcp-cloud-storage#6,
  // gcp-cloudsql-postgres#5 and #9).
  allowedCommands: ['^node scripts/bump-nginx-tag\\.js$', '^node \\.github/scripts/bump-tofu-sha\\.js$'],
  dependencyDashboard: { enabled: false },

  // Only the managers below. No npm, no go.mod, no docker FROM: those layers are
  // owned elsewhere (Dependabot / the base-image work), and this must never open
  // a PR nobody asked for.
  // No dockerfile manager: the FROM line belongs to the base-image owner, who bumps it with Dependabot
  // (package-ecosystem: docker, label base-image). Two bots on one line means two PRs for one change.
  // No github-actions manager and no manager that writes under .github/workflows: that would
  // require the App to hold Workflows: write across the org. Dependabot owns those files.
  enabledManagers: ['custom.regex', 'gomod', 'npm'],
  postUpdateOptions: ['gomodTidy'],
  // No fixed reviewer: anyone may approve and merge these PRs. bot-prs-digest posts the open ones to
  // Slack every cycle, which is how they get noticed.

  // The workflow cron is the scheduler; Renovate itself must not add a second gate.
  schedule: ['at any time'],
  // dryRun is driven by the RENOVATE_DRY_RUN env var set in the workflow, not here:
  // one source of truth, and it is the only form the action forwards into the container.

  // The App deliberately has no "vulnerability alerts" permission, and this run does
  // not use Dependabot alerts to decide anything. Without this Renovate warns on every repo.
  // OSV-based fix PRs get these settings forced onto them (Renovate merges vulnerabilityAlerts
  // into the rule it builds for each advisory), so only real vulnerability fixes carry "security":
  // that label is what Vanta tracks as a remediation task.
  vulnerabilityAlerts: { enabled: false, labels: ['dependencies', 'security'] },
  // OSV knows the CVEs of gomod/npm deps: those updates are raised immediately and labelled as security.
  osvVulnerabilityAlerts: true,

  automerge: false,
  prConcurrentLimit: 10,
  prHourlyLimit: 0,
  labels: ['dependencies'],
  // The org's branch-validation check only accepts conventional-commit prefixes
  // (feat|fix|chore|...). A "renovate/" branch fails it before anyone reads the PR.
  // branchPrefixOld lets Renovate migrate the branch it already opened under the
  // old prefix instead of abandoning that PR and opening a duplicate.
  branchPrefix: 'fix/renovate-',
  branchPrefixOld: 'renovate/',

  // fix(deps): is what release-please needs to cut a patch and republish the image.
  semanticCommits: 'enabled',
  semanticCommitType: 'fix',
  semanticCommitScope: 'deps',

  customManagers: [
    // np is installed from its CDN; releases on GitHub are stale, tags are current.
    { customType: 'regex', managerFilePatterns: DOCKERFILES,
      matchStrings: ['ARG NP_VERSION=v?(?<currentValue>[0-9][0-9.]*)'],
      depNameTemplate: 'nullplatform/cli', datasourceTemplate: 'github-tags', extractVersionTemplate: '^v?(?<version>.*)$' },
    // np-nginx's base pin (main-config.json base_version) is managed by that repo's own renovate.json: it changes with its Dockerfile.
    // fluent-bit on the customer AMI: install.sh honours FLUENT_BIT_RELEASE_VERSION; releases are tagged vX.Y.Z.
    { customType: 'regex', managerFilePatterns: ['/(^|/)main-config\\.json$/'],
      matchStrings: ['"binary_version":\\s*"(?<currentValue>[0-9][0-9.]*)"'],
      depNameTemplate: 'fluent/fluent-bit', datasourceTemplate: 'github-releases', extractVersionTemplate: '^v?(?<version>.*)$' },
    // cloudwatch.so is copied out of aws-for-fluent-bit at this tag.
    { customType: 'regex', managerFilePatterns: ['/(^|/)main-config\\.json$/'],
      matchStrings: ['"cloudwatch_plugin_image":\\s*"(?<currentValue>[0-9][0-9.]*)"'],
      depNameTemplate: 'public.ecr.aws/aws-observability/aws-for-fluent-bit', datasourceTemplate: 'docker', versioningTemplate: 'docker' },
    arg('TOFU', 'opentofu/opentofu'),
    // The services' do_tofu scripts pin the tofu the agent downloads when the worker has none
    // (TOFU_VERSION="x.y.z"). Bumping only the Dockerfile ARG left the two apart: sqlserver's
    // parity test failed on the 1.13.2 bump (services-sqlserver-rds#29), and sns/valkey still
    // pin 1.12.6 under a 1.13.2 image. Same depName, so both land in the one "pinned binaries" PR.
    { customType: 'regex', managerFilePatterns: ['/(^|/)do_tofu$/'],
      matchStrings: ['TOFU_VERSION="v?(?<currentValue>[0-9][0-9.]*)"'],
      depNameTemplate: 'opentofu/opentofu', datasourceTemplate: 'github-releases', extractVersionTemplate: '^v?(?<version>.*)$' },
    arg('HELM', 'helm/helm'),
    arg('KUBECTL', 'kubernetes/kubernetes'),
    arg('FLUENT_BIT', 'fluent/fluent-bit'),
    // Binaries downloaded from GitHub releases pin their version in an ARG used in both the
    // release directory and the asset name. A matcher on the bare URL only rewrote the
    // directory and left the old asset name, which 404'd (traffic-kong-gateway-base-image#2,
    // performance-prometheus#6); both Dockerfiles now use these ARGs.
    arg('DECK', 'kong/deck'),
    arg('PROMETHEUS', 'prometheus/prometheus'),
    arg('YACE', 'nerdswords/yet-another-cloudwatch-exporter'),
    arg('TIMESTREAM_ADAPTER', 'dpattmann/prometheus-timestream-adapter'),
  ],

  packageRules: [
    { matchManagers: ['gomod'], groupName: 'go modules' },
    { matchManagers: ['npm'], groupName: 'npm packages' },
    // Already covered by Dependabot there.
    { matchManagers: ['npm'], matchRepositories: ['nullplatform/platform-feature-flag'], enabled: false },
    // One PR per repo with every pin in it: scopes declares three in the same
    // Dockerfile, and three PRs against one file would conflict with each other.
    { matchManagers: ['custom.regex'], groupName: 'pinned binaries' },

    // Majors are never proposed automatically, for anything. A major is a
    // compatibility decision, not a dependency bump.
    { matchUpdateTypes: ['major'], enabled: false },
    // Below 1.0, semver puts breaking changes in the minor: @nullplatform/plugin 0.1.9 -> 0.3.0
    // rewrote defineService and dropped subpaths, and it arrived as a "minor" that built green
    // and crashed the worker on load (services-public-ecr#15, scopes-databricks#14). An npm 0.x
    // minor is a major here. gomod stays out on purpose: golang.org/x/* are all v0.x and their
    // minors are routine (and often security) updates.
    { matchManagers: ['npm'], matchCurrentVersion: '<1.0.0', matchUpdateTypes: ['minor'], enabled: false },


    // Ceilings measured in Sep 2026. Raising either one is a policy change.
    // Helm 4 carries breaking changes; 3.22.0 already scans clean.
    { matchDepNames: ['helm/helm'], allowedVersions: '<4' },
    // kubectl supports +-1 minor against the cluster. No version <=1.31 improves
    // on the current findings; 1.37.0 clears them but is seven minors away.
    // Moving this decides which Kubernetes version we stop supporting.
    { matchDepNames: ['kubernetes/kubernetes'], allowedVersions: '<1.32' },

    // The AMI's fluent-bit is not free to move: fluentbit_run.sh loads cloudwatch.so
    // through -e, and that plugin is copied out of aws-for-fluent-bit:3.1.1, which ships
    // fluent-bit 4.2.0. A 5.x binary refuses a 4.2 plugin and fluent-bit stops starting,
    // which on a log agent means silence, not an error. The k8s-tools container loads no
    // external plugin and is deliberately left out of this rule.
    { matchRepositories: ['nullplatform/customers-aws-image'],
      matchDepNames: ['fluent/fluent-bit'], allowedVersions: '<5' },

    // The other half of that pair, and the reason it cannot be automated: the plugin image
    // is versioned 3.x while the fluent-bit inside it is not. 3.1.1 carries 4.2.0; 3.4.17
    // carries 5.0.9. Renovate reads that as a MINOR bump, so the no-majors rule above does
    // not catch it, and the run would hand a 4.2 binary a 5.0 plugin -- fluent-bit then
    // refuses to start, which on a log agent is silence rather than an error. This pin moves
    // only together with binary_version, by hand, after checking the ABI they share.
    { matchRepositories: ['nullplatform/customers-aws-image'],
      matchDepNames: ['public.ecr.aws/aws-observability/aws-for-fluent-bit'], enabled: false },
  ],
};
