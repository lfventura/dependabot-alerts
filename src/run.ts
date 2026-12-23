import * as core from "@actions/core";
import * as github from "@actions/github";

/**
 * Splits a raw, comma/newline separated list of glob patterns into a clean
 * array: each entry trimmed, blank entries (from consecutive separators or
 * surrounding whitespace) dropped. Mirrors the parsing used by the sibling
 * `list-repository-languages` action's `parseExcludePatterns`.
 */
export function parseIgnoreManifestPaths(raw: string): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(/[\n,]/)
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern.length > 0);
}

function escapeRegExpChar(char: string): string {
  return /[.*+?^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
}

// Translates one path segment (no "/" inside) into the equivalent regex
// source, where "*" matches any run of characters but never crosses into
// another segment (that boundary is enforced by the caller, which joins
// segments with literal "/" characters).
function segmentToRegExpSource(segment: string): string {
  let source = "";
  for (const char of segment) {
    source += char === "*" ? "[^/]*" : escapeRegExpChar(char);
  }
  return source;
}

/**
 * Compiles one `ignore_manifest_paths` glob into an anchored, case-sensitive
 * RegExp that matches a full repository-relative path.
 *
 * - A leading "/" only states (redundantly) that the pattern is anchored at
 *   the repository root, which every pattern already is: there is no
 *   "match at any depth" behavior, so it is stripped and otherwise ignored.
 * - "*" matches within a single path segment only (it never crosses "/").
 * - A whole "**" segment matches zero or more path segments, crossing "/"
 *   freely. A trailing "/**" (e.g. "prefix/**") therefore also matches the
 *   bare "prefix" path itself (the "zero segments" case) — this is the
 *   common glob convention for a trailing globstar and is the intended
 *   behavior here.
 */
function compileManifestPathPattern(pattern: string): RegExp {
  const normalized = pattern.startsWith("/") ? pattern.slice(1) : pattern;
  const segments = normalized
    .split("/")
    .filter(
      (segment, index, all) => !(segment === "**" && all[index - 1] === "**"),
    );

  let source = "";
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    if (segment === "**") {
      const isFirst = index === 0;
      const isLast = index === segments.length - 1;
      if (isFirst && isLast) {
        // The whole pattern is "**": matches any path, including an empty one.
        source = ".*";
        break;
      }
      if (isFirst) {
        source += "(?:.*/)?"; // "**/rest": zero or more leading segments.
      } else if (isLast) {
        source += "(?:/.*)?"; // "prefix/**": zero or more trailing segments.
      } else {
        source += "(?:/.*)?/"; // "a/**/b": zero or more segments in between.
      }
      continue;
    }

    if (index > 0 && segments[index - 1] !== "**") {
      source += "/";
    }
    source += segmentToRegExpSource(segment);
  }

  return new RegExp(`^${source}$`);
}

/**
 * True when `manifestPath` matches at least one of the (already parsed)
 * `ignore_manifest_paths` glob patterns. An empty/undefined path never
 * matches anything (and never throws); matching is always case-sensitive.
 */
export function isIgnoredManifestPath(
  manifestPath: string | undefined,
  patterns: string[],
): boolean {
  if (!manifestPath) {
    return false;
  }
  return patterns.some((pattern) =>
    compileManifestPathPattern(pattern).test(manifestPath),
  );
}

export async function run(): Promise<void> {
  try {
    // Get the inputs from the workflow file
    const token: string = core.getInput("github_token");
    const owner: string = core.getInput("owner");
    const repo: string = core.getInput("repo");
    const doNotBreakPRCheck: boolean =
      core.getInput("do_not_break_pr_check") === "true";
    const ignoreManifestPatterns: string[] = parseIgnoreManifestPaths(
      core.getInput("ignore_manifest_paths"),
    );
    const allSeverities = ["critical", "high", "medium", "low"];  
    const maxAlertsThreshold: Record<string, number> = {};
      allSeverities.forEach((severity) => {
      maxAlertsThreshold[severity] = parseInt(
        core.getInput(`max_${severity}_alerts`),
        10,
      );
    });

    const octokit: ReturnType<typeof github.getOctokit> =
      github.getOctokit(token);

    // Fetch Dependabot Alerts
    let alerts = await octokit.paginate(
      octokit.rest.dependabot.listAlertsForRepo,
      {
        owner,
        repo,
        state: "open",
        per_page: 100, // Fetch up to 100 alerts per page
      },
    );
    // core.info(`All alert message: ${JSON.stringify(alerts, null, 2)}`);

    // Fetch files changed in the PR. If it's a PR workflow we are going to use this to filter alerts
    const prNumber = github.context.payload.pull_request?.number;
    let prFiles: string[] = [];
    if (prNumber) {
      const files = await octokit.paginate(octokit.rest.pulls.listFiles, {
        owner,
        repo,
        pull_number: prNumber,
      });
      prFiles = files.map((file) => file.filename);
      core.info(
        "This is a PR Check. The following files are not being validated as it might have fixes: " +
          prFiles.join(", "),
      );
    }

    // Group alerts by severity level dynamically
    const severityCounts: Record<string, number> = {};
    const breakingAlerts: string[] = []; // Array to store formatted alert details
    const nonBreakingAlerts: string[] = []; // Array to store formatted alert details
    const breakingAlertsPRFiles: string[] = []; // Array to store alert files that are part of the PR
    const nonBreakingAlertsPRFiles: string[] = []; // Array to store alert files that are part of the PR
    const disregardAlerts: number[] = []; // Array to store alert files that are part of the PR

    // Partition out alerts whose manifest path matches `ignore_manifest_paths`
    // BEFORE any of the counting/PR-file logic below runs. This keeps the
    // ignore-glob exemption fully independent from the PR-file exemption,
    // and it is also why this feature is a no-op when the input is empty:
    // nothing gets partitioned out, so "alerts" below is left unchanged.
    const ignoredAlerts: typeof alerts = [];
    const consideredAlerts: typeof alerts = [];
    alerts.forEach((alert) => {
      if (
        isIgnoredManifestPath(
          alert.dependency.manifest_path,
          ignoreManifestPatterns,
        )
      ) {
        ignoredAlerts.push(alert);
      } else {
        consideredAlerts.push(alert);
      }
    });
    alerts = consideredAlerts;
    core.info(
      `${ignoredAlerts.length} alert(s) ignored because their manifest path matched "ignore_manifest_paths".`,
    );

    alerts.forEach((alert) => {
      const severity =
        alert.security_advisory.severity || "unknown";
      severityCounts[severity] = (severityCounts[severity] || 0) + 1;
    });
    alerts.forEach((alert) => {
      const severity =
        alert.security_advisory.severity || "unknown";
      // Check if the alert file is part of the PR
      const alertFile = alert.dependency.manifest_path || ""; // || '' to avoid undefined, but is it necessary?
      const isFileInPR = prFiles.includes(alertFile);

      // Format each alert with severity, description, and link
      const formattedAlert = `**${severity.toUpperCase()}** - ${alert.security_advisory.summary} - [Details](${alert.html_url})`;

      if (
        !isNaN(maxAlertsThreshold[severity]) &&
        severityCounts[severity] > maxAlertsThreshold[severity] &&
        !isFileInPR
      ) {
        breakingAlerts.push(formattedAlert);
      } else if (!isFileInPR) {
        nonBreakingAlerts.push(formattedAlert);
      }
      if (
        !isNaN(maxAlertsThreshold[severity]) &&
        severityCounts[severity] > maxAlertsThreshold[severity] &&
        isFileInPR
      ) {
        breakingAlertsPRFiles.push(formattedAlert);
        disregardAlerts.push(alerts.indexOf(alert));
        severityCounts[severity] = severityCounts[severity] - 1;
      } else if (isFileInPR) {
        nonBreakingAlertsPRFiles.push(formattedAlert);
        disregardAlerts.push(alerts.indexOf(alert));
        severityCounts[severity] = severityCounts[severity] - 1;
      }
    });

    // Remove alerts that are part of the PR
    alerts = alerts.filter((_, index) => !disregardAlerts.includes(index));

    // Prepare output summary dynamically
    const summaryLines = Object.entries(severityCounts).map(
      ([severity, count]) =>
        `- **${severity.toUpperCase()}** Total Alerts: ${count}, Threshold: ${
          isNaN(maxAlertsThreshold[severity])
            ? "Notify only"
            : `Breaks when > ${maxAlertsThreshold[severity]}`
        }`,
    );

    // Prepare output summary
    const summaryTitleSuccess = `# 🟢 Dependabot Alerts (Main Branch) 🟢`;
    const summaryTitleFailure = `# 🔴 Dependabot Alerts (Main Branch) 🔴`;

    // BEGIN: Define helper variable for summary breakingMessage
    const breakingMessage =
      breakingAlerts.length > 0
        ? `
## Please address these issues before merging this PR:
${breakingAlerts.join("\n")}
        `
        : "";
    // END: Define helper variable for summary breakingMessage
    // BEGIN: Define helper variable for summary nonBreakingMessage
    const nonBreakingMessage =
      nonBreakingAlerts.length > 0
        ? `
## Please consider these issues for the upcoming service update, the next release maybe blocked until solution:
${nonBreakingAlerts.join("\n")}
        `
        : "";
    // END: Define helper variable for summary nonBreakingMessage
    // BEGIN: Define helper variable for summary breakingMessagePRFiles
    const breakingMessagePRFiles =
      breakingAlertsPRFiles.length > 0 || nonBreakingAlertsPRFiles.length > 0
        ? `
### The following alerts are for files that are part of this PR, because of this their status on main are not being validated, but take in consideration that if the fixes are not being done, the next release maybe blocked until solution:
${breakingAlertsPRFiles.join("\n")}
${nonBreakingAlertsPRFiles.join("\n")}
        `
        : "";
    //  END: Define helper variable for summary breakingMessagePRFiles
    // BEGIN: Define helper variable for summary ignoredAlertsMessage
    const ignoredAlertsFormatted = ignoredAlerts.map((alert) => {
      const severity = alert.security_advisory.severity || "unknown";
      const manifestPath =
        alert.dependency.manifest_path || "(unknown manifest path)";
      return `**${severity.toUpperCase()}** - ${alert.security_advisory.summary} - \`${manifestPath}\` - [Details](${alert.html_url})`;
    });
    const ignoredAlertsMessage =
      ignoredAlertsFormatted.length > 0
        ? `
### Ignored by \`ignore_manifest_paths\`
The following ${ignoredAlertsFormatted.length} alert(s) were excluded from the counts and thresholds above because their manifest path matched one of the configured \`ignore_manifest_paths\` patterns:
${ignoredAlertsFormatted.join("\n")}
        `
        : "";
    // END: Define helper variable for summary ignoredAlertsMessage
    // BEGIN: Define summary message
    const summary = `
${breakingAlerts.length > 0 ? summaryTitleFailure : summaryTitleSuccess}
## Summary
- **TOTAL** Alerts: ${alerts.length}
${summaryLines.length > 0 ? summaryLines.join("\n") : ""}${breakingMessage.length > 0 ? breakingMessage : ""}${nonBreakingMessage.length > 0 ? nonBreakingMessage : ""}${breakingMessagePRFiles.length > 0 ? breakingMessagePRFiles : ""}${ignoredAlertsMessage.length > 0 ? ignoredAlertsMessage : ""}`;
    // END: Define summary message

    let conclusion: "failure" | "success";
    conclusion = "success";
    if (!prNumber || (prNumber && !doNotBreakPRCheck)) {
     allSeverities.forEach((severity) => {
        if (severityCounts[severity] > maxAlertsThreshold[severity]) {
          conclusion = "failure";
          return;
        }
      });
    }

    // Declares the final summary message
    const commentIdentifier = "<!-- Dependabot Alerts Comment -->"; // Unique identifier
    const footerMessage = `\n[Go to Dependabot](https://github.com/${owner}/${repo}/security/dependabot).`; // Footer message      
    const maxCommentLength = 65530; // Maximum comment length

    let body = `${commentIdentifier}\n${summary}`;
    let bodyWithFooter = `${body}${footerMessage}`;

    // Check if comment exceeds the maximum length
    if (bodyWithFooter.length > maxCommentLength) {
      const truncatedMessage = `\n**Truncated:** ${footerMessage}`;
      // Truncate the body and add the see more details link
      body = `${commentIdentifier}\n${body.slice(0, maxCommentLength - truncatedMessage.length - commentIdentifier.length)}...\n${truncatedMessage}`;
    }
    else {
      body = bodyWithFooter;
    }

    // Action Summary logic
    core.summary.addHeading("Code Scanning Alerts Summary");
    core.summary.addRaw(body, true);
    await core.summary.write({ overwrite: true });

    // Comment logic
    if (prNumber) {
      // Get all PR Comments
      const { data: comments } = await octokit.rest.issues.listComments({
        owner,
        repo,
        issue_number: prNumber,
      });

      // Procura por um comentário existente criado por esta Action
      const existingComment = comments.find((comment) =>
        comment.body?.startsWith(commentIdentifier),
      );

      if (existingComment) {
        // Updates the existing comment
        await octokit.rest.issues.updateComment({
          owner,
          repo,
          comment_id: existingComment.id,
          body: `${body}`,
        });
        core.info(
          `Updated existing comment (ID: ${existingComment.id}) on PR #${prNumber}`,
        );
      } else {
        // Creates a new comment
        await octokit.rest.issues.createComment({
          owner,
          repo,
          issue_number: prNumber,
          body: `${body}`,
        });
        core.info(`Created a new comment on PR #${prNumber}`);
      }
    } else {
      core.info("No PR number found. Skipping comment creation.");
    }

    // Set outputs for the action
    core.setOutput("total_alerts", alerts.length);
    core.setOutput("ignored_alerts", ignoredAlerts.length);
   allSeverities.forEach((severity) => {
      core.setOutput(`${severity}_alerts`, severityCounts[severity] || 0);
      core.setOutput(
        `${severity}_alerts_threshold`,
        isNaN(maxAlertsThreshold[severity]) ? -1 : maxAlertsThreshold[severity],
      );
    });

    core.info(`summary: ${summary}`);
    core.setOutput("conclusion", conclusion);

    if (conclusion == "success") {
      core.info("Dependabot Alerts threshold not exceeded");
    } else {
      core.setFailed("Dependabot alerts exceed the allowed thresholds");
    }
  } catch (error) {
    if (error instanceof Error) {
      core.setFailed(error.message);
      console.log(error);
    } else {
      core.setFailed(String(error));
      console.log(String(error));
    }
  }
}
