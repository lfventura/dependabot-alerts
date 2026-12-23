import * as core from "@actions/core";
import * as github from "@actions/github";
import { run, parseIgnoreManifestPaths, isIgnoredManifestPath } from "./run";

jest.mock("@actions/core");
jest.mock("@actions/github");

describe("run", () => {
  const mockGetInput = core.getInput as jest.MockedFunction<
    typeof core.getInput
  >;
  const mockSetOutput = core.setOutput as jest.MockedFunction<
    typeof core.setOutput
  >;
  const mockSetFailed = core.setFailed as jest.MockedFunction<
    typeof core.setFailed
  >;
  //   const mockInfo = core.info as jest.MockedFunction<typeof core.info>;
  const mockGetOctokit = github.getOctokit as jest.MockedFunction<
    typeof github.getOctokit
  >;

  let mockOctokit: any;

  beforeEach(() => {
    jest.clearAllMocks();

    mockOctokit = {
      paginate: jest.fn(),
      rest: {
        dependabot: {
          listAlertsForRepo: jest.fn(),
        },
        pulls: {
          listFiles: jest.fn(),
        },
        issues: {
          listComments: jest.fn(), // Adiciona o mock para listComments
          createComment: jest.fn(), // Adiciona o mock para createComment
          updateComment: jest.fn(), // Adiciona o mock para updateComment
        },
      },
    };

    mockGetOctokit.mockReturnValue(mockOctokit);
  });

  it("should handle no alerts and succeed", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "false",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
      };
      return inputs[name];
    });

    mockOctokit.paginate.mockResolvedValueOnce([]); // No alerts

    await run();
    // console.log("Mock calls:", mockSetOutput.mock.calls);
    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("high_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("medium_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("low_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts_threshold", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("high_alerts_threshold", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("medium_alerts_threshold", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("low_alerts_threshold", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "success");
  });

  it("should fail when alerts exceed thresholds", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "false",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
      };
      return inputs[name];
    });

    mockOctokit.paginate.mockResolvedValueOnce([
      {
        security_advisory: {
          severity: "critical",
          summary: "Critical issue",
        },
        dependency: {
          manifest_path: "package.json",
        },
        html_url: "http://example.com/1",
      },
    ]); // One critical alert

    await run();

    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts_threshold", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "failure");
    expect(mockSetFailed).toHaveBeenCalledWith(
      "Dependabot alerts exceed the allowed thresholds",
    );
  });

  it("should not fail when have alerts but not exceed thresholds", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "false",
        max_critical_alerts: "10",
        max_high_alerts: "10",
        max_medium_alerts: "10",
        max_low_alerts: "10",
      };
      return inputs[name];
    });

    mockOctokit.paginate.mockResolvedValueOnce([
      {
        security_advisory: {
          severity: "critical",
          summary: "Critical issue",
        },
        dependency: {
          manifest_path: "package.json",
        },
        html_url: "http://example.com/1",
      },
    ]); // One critical alert

    await run();
    // console.log("Mock calls:", mockSetOutput.mock.calls);

    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts_threshold", 10);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "success");
  });

  it("should handle PR-specific alerts and not fail due do_not_break_pr_checks", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "true",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
      };
      return inputs[name];
    });

    github.context.payload = {
      pull_request: {
        number: 123,
      },
    };

    mockOctokit.rest.issues.listComments.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: [
              {
                id: 1,
                body: "<!-- Dependabot Alerts Comment -->\nExisting comment body",
              },
            ],
          });
        }
        return Promise.resolve({ data: [] });
      },
    );

    mockOctokit.rest.issues.createComment.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
        body,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: {
              id: 2,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to create comment"));
      },
    );

    mockOctokit.rest.issues.updateComment.mockImplementation(
      ({
        owner,
        repo,
        comment_id,
        body,
      }: {
        owner: string;
        repo: string;
        comment_id: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          comment_id === 1
        ) {
          return Promise.resolve({
            data: {
              id: 1,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to update comment"));
      },
    );

    mockOctokit.paginate.mockImplementation((fn: any) => {
      if (fn === mockOctokit.rest.pulls.listFiles) {
        // Retorna os arquivos do PR
        return Promise.resolve([{ filename: "file.js" }]);
      } else if (fn === mockOctokit.rest.dependabot.listAlertsForRepo) {
        // Retorna os alertas de segurança
        return Promise.resolve([
          {
            security_advisory: {
              severity: "critical",
              summary: "Critical issue",
            },
            dependency: {
              manifest_path: "package.json",
            },
            html_url: "http://example.com/1",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    await run();
    // console.log("Mock calls:", mockSetOutput.mock.calls);
    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "success");
  });

  it("should handle PR-specific alerts and fail", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "false",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
      };
      return inputs[name];
    });

    github.context.payload = {
      pull_request: {
        number: 123,
      },
    };

    mockOctokit.rest.issues.listComments.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: [
              {
                id: 1,
                body: "<!-- Dependabot Alerts Comment -->\nExisting comment body",
              },
            ],
          });
        }
        return Promise.resolve({ data: [] });
      },
    );

    mockOctokit.rest.issues.createComment.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
        body,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: {
              id: 2,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to create comment"));
      },
    );

    mockOctokit.rest.issues.updateComment.mockImplementation(
      ({
        owner,
        repo,
        comment_id,
        body,
      }: {
        owner: string;
        repo: string;
        comment_id: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          comment_id === 1
        ) {
          return Promise.resolve({
            data: {
              id: 1,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to update comment"));
      },
    );

    mockOctokit.paginate.mockImplementation((fn: any) => {
      if (fn === mockOctokit.rest.pulls.listFiles) {
        // Retorna os arquivos do PR
        return Promise.resolve([{ filename: "file2.js" }]);
      } else if (fn === mockOctokit.rest.dependabot.listAlertsForRepo) {
        // Retorna os alertas de segurança
        return Promise.resolve([
          {
            security_advisory: {
              severity: "critical",
              summary: "Critical issue",
            },
            dependency: {
              manifest_path: "package.json",
            },
            html_url: "http://example.com/1",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    await run();
    // console.log("Mock calls:", mockSetOutput.mock.calls);
    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "failure");
    expect(mockSetFailed).toHaveBeenCalledWith(
      "Dependabot alerts exceed the allowed thresholds",
    );
  });

  it("should handle PR-specific alerts and not fail due file in PR is PR with alert", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "false",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
      };
      return inputs[name];
    });

    github.context.payload = {
      pull_request: {
        number: 123,
      },
    };

    mockOctokit.rest.issues.listComments.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: [
              {
                id: 1,
                body: "<!-- Dependabot Alerts Comment -->\nExisting comment body",
              },
            ],
          });
        }
        return Promise.resolve({ data: [] });
      },
    );

    mockOctokit.rest.issues.createComment.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
        body,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: {
              id: 2,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to create comment"));
      },
    );

    mockOctokit.rest.issues.updateComment.mockImplementation(
      ({
        owner,
        repo,
        comment_id,
        body,
      }: {
        owner: string;
        repo: string;
        comment_id: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          comment_id === 1
        ) {
          return Promise.resolve({
            data: {
              id: 1,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to update comment"));
      },
    );

    mockOctokit.paginate.mockImplementation((fn: any) => {
      if (fn === mockOctokit.rest.pulls.listFiles) {
        // Retorna os arquivos do PR
        return Promise.resolve([
          { filename: "package.json" },
          { filename: "package2.json" },
        ]);
      } else if (fn === mockOctokit.rest.dependabot.listAlertsForRepo) {
        // Retorna os alertas de segurança
        return Promise.resolve([
          {
            security_advisory: {
              severity: "critical",
              summary: "Critical issue",
            },
            dependency: {
              manifest_path: "package.json",
            },
            html_url: "http://example.com/1",
          },
          {
            security_advisory: {
              severity: "critical",
              summary: "Critical issue 2",
            },
            dependency: {
              manifest_path: "package2.json",
            },
            html_url: "http://example.com/1",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    await run();
    // console.log("Mock calls:", mockSetOutput.mock.calls);
    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "success");
  });

  it("should handle PR-specific alerts and fail because not all PR files are in the alert list", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "false",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
      };
      return inputs[name];
    });

    github.context.payload = {
      pull_request: {
        number: 123,
      },
    };

    mockOctokit.rest.issues.listComments.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: [
              {
                id: 1,
                body: "<!-- Dependabot Alerts Comment -->\nExisting comment body",
              },
            ],
          });
        }
        return Promise.resolve({ data: [] });
      },
    );

    mockOctokit.rest.issues.createComment.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
        body,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: {
              id: 2,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to create comment"));
      },
    );

    mockOctokit.rest.issues.updateComment.mockImplementation(
      ({
        owner,
        repo,
        comment_id,
        body,
      }: {
        owner: string;
        repo: string;
        comment_id: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          comment_id === 1
        ) {
          return Promise.resolve({
            data: {
              id: 1,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to update comment"));
      },
    );

    mockOctokit.paginate.mockImplementation((fn: any) => {
      if (fn === mockOctokit.rest.pulls.listFiles) {
        // Retorna os arquivos do PR
        return Promise.resolve([{ filename: "package.json" }]);
      } else if (fn === mockOctokit.rest.dependabot.listAlertsForRepo) {
        // Retorna os alertas de segurança
        return Promise.resolve([
          {
            security_advisory: {
              severity: "critical",
              summary: "Critical issue",
            },
            dependency: {
              manifest_path: "package.json",
            },
            html_url: "http://example.com/1",
          },
          {
            security_advisory: {
              severity: "critical",
              summary: "Critical issue",
            },
            dependency: {
              manifest_path: "package2.json",
            },
            html_url: "http://example.com/1",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    await run();
    // console.log("Mock calls:", mockSetOutput.mock.calls);
    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "failure");
    expect(mockSetFailed).toHaveBeenCalledWith(
      "Dependabot alerts exceed the allowed thresholds",
    );
  });

  it("should handle PR-specific alerts and not fail due do_not_break_pr_checks, creating new comment", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "true",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
      };
      return inputs[name];
    });

    github.context.payload = {
      pull_request: {
        number: 123,
      },
    };

    mockOctokit.rest.issues.listComments.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: [],
          });
        }
        return Promise.resolve({ data: [] });
      },
    );

    mockOctokit.rest.issues.createComment.mockImplementation(
      ({
        owner,
        repo,
        issue_number,
        body,
      }: {
        owner: string;
        repo: string;
        issue_number: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          issue_number === 123
        ) {
          return Promise.resolve({
            data: {
              id: 2,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to create comment"));
      },
    );

    mockOctokit.rest.issues.updateComment.mockImplementation(
      ({
        owner,
        repo,
        comment_id,
        body,
      }: {
        owner: string;
        repo: string;
        comment_id: number;
        body: string;
      }) => {
        if (
          owner === "test-owner" &&
          repo === "test-repo" &&
          comment_id === 1
        ) {
          return Promise.resolve({
            data: {
              id: 1,
              body,
            },
          });
        }
        return Promise.reject(new Error("Failed to update comment"));
      },
    );

    mockOctokit.paginate.mockImplementation((fn: any) => {
      if (fn === mockOctokit.rest.pulls.listFiles) {
        // Retorna os arquivos do PR
        return Promise.resolve([{ filename: "file4.js" }]);
      } else if (fn === mockOctokit.rest.dependabot.listAlertsForRepo) {
        // Retorna os alertas de segurança
        return Promise.resolve([
          {
            security_advisory: {
              severity: "critical",
              summary: "Critical issue",
            },
            dependency: {
              manifest_path: "package.json",
            },
            html_url: "http://example.com/1",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    await run();
    // console.log("Mock calls:", mockSetOutput.mock.calls);
    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "success");
  });

  it("should handle errors gracefully", async () => {
    const errorMessage = "Something went wrong";
    mockGetInput.mockImplementation(() => {
      throw new Error(errorMessage);
    });

    await run();

    expect(mockSetFailed).toHaveBeenCalledWith(errorMessage);
  });

  it("should behave identically when ignore_manifest_paths is empty, and report zero ignored alerts", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        sha: "test-sha",
        do_not_break_pr_check: "false",
        max_critical_alerts: "10",
        max_high_alerts: "10",
        max_medium_alerts: "10",
        max_low_alerts: "10",
        ignore_manifest_paths: "",
      };
      return inputs[name];
    });

    github.context.payload = {};

    mockOctokit.paginate.mockResolvedValueOnce([
      {
        security_advisory: {
          severity: "critical",
          summary: "Critical issue",
        },
        dependency: {
          manifest_path: "package.json",
        },
        html_url: "http://example.com/1",
      },
    ]); // Same single critical alert as "should not fail when have alerts but not exceed thresholds"

    await run();

    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("critical_alerts_threshold", 10);
    expect(mockSetOutput).toHaveBeenCalledWith("ignored_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "success");
  });

  it("should exclude an alert matching ignore_manifest_paths from counts and the breaking list", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        do_not_break_pr_check: "false",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
        ignore_manifest_paths: ".agents/**",
      };
      return inputs[name];
    });

    github.context.payload = {};

    mockOctokit.paginate.mockResolvedValueOnce([
      {
        security_advisory: {
          severity: "high",
          summary: "Ignored issue under an APM path",
        },
        dependency: {
          manifest_path: ".agents/skills/x/package-lock.json",
        },
        html_url: "http://example.com/ignored",
      },
      {
        security_advisory: {
          severity: "high",
          summary: "Real issue in the app's own manifest",
        },
        dependency: {
          manifest_path: "package.json",
        },
        html_url: "http://example.com/real",
      },
    ]);

    await run();

    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("high_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("ignored_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "failure");

    const summaryBody = (core.summary.addRaw as jest.Mock).mock
      .calls[0][0] as string;
    expect(summaryBody).toContain("### Ignored by `ignore_manifest_paths`");
    expect(summaryBody).toContain("Ignored issue under an APM path");
    expect(summaryBody).toContain("Real issue in the app's own manifest");
  });

  it("should parse comma and newline separated patterns together, including blank entries, and ignore alerts matching either", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        do_not_break_pr_check: "false",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
        ignore_manifest_paths: "\n.agents/**, , \n\n.claude/**,\n  \n",
      };
      return inputs[name];
    });

    github.context.payload = {};

    mockOctokit.paginate.mockResolvedValueOnce([
      {
        security_advisory: {
          severity: "medium",
          summary: "Issue under .agents",
        },
        dependency: {
          manifest_path: ".agents/skills/x/package-lock.json",
        },
        html_url: "http://example.com/a",
      },
      {
        security_advisory: {
          severity: "medium",
          summary: "Issue under .claude",
        },
        dependency: {
          manifest_path: ".claude/skills/x/package-lock.json",
        },
        html_url: "http://example.com/b",
      },
    ]);

    await run();

    expect(mockSetOutput).toHaveBeenCalledWith("total_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("medium_alerts", 0);
    expect(mockSetOutput).toHaveBeenCalledWith("ignored_alerts", 2);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "success");
  });

  it("should not let an ignored alert mask a real threshold breach from a separate, non-ignored alert", async () => {
    // Two HIGH alerts with max_high_alerts = 0: if the ignored one were
    // still counted, it alone would already exceed the threshold; but it is
    // ignored, so its presence must not matter at all. The other, truly
    // non-ignored alert exceeds the same threshold on its own, so the run
    // must still (correctly) fail because of it, proving the ignore does not
    // mask a real, separate breach.
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        do_not_break_pr_check: "false",
        max_critical_alerts: "0",
        max_high_alerts: "0",
        max_medium_alerts: "0",
        max_low_alerts: "0",
        ignore_manifest_paths: ".agents/**",
      };
      return inputs[name];
    });

    github.context.payload = {};

    mockOctokit.paginate.mockResolvedValueOnce([
      {
        security_advisory: {
          severity: "high",
          summary: "Ignored issue under an APM path",
        },
        dependency: {
          manifest_path: ".agents/skills/x/package-lock.json",
        },
        html_url: "http://example.com/ignored",
      },
      {
        security_advisory: {
          severity: "high",
          summary: "Separate real issue",
        },
        dependency: {
          manifest_path: "package.json",
        },
        html_url: "http://example.com/real",
      },
    ]);

    await run();

    expect(mockSetOutput).toHaveBeenCalledWith("high_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("ignored_alerts", 1);
    expect(mockSetOutput).toHaveBeenCalledWith("conclusion", "failure");
    expect(mockSetFailed).toHaveBeenCalledWith(
      "Dependabot alerts exceed the allowed thresholds",
    );
  });

  it("should omit the ignored-alerts section from the summary when nothing is ignored", async () => {
    mockGetInput.mockImplementation((name: string) => {
      const inputs: Record<string, string> = {
        github_token: "fake-token",
        owner: "test-owner",
        repo: "test-repo",
        do_not_break_pr_check: "false",
        max_critical_alerts: "10",
        max_high_alerts: "10",
        max_medium_alerts: "10",
        max_low_alerts: "10",
      };
      return inputs[name];
    });

    github.context.payload = {};

    mockOctokit.paginate.mockResolvedValueOnce([
      {
        security_advisory: {
          severity: "critical",
          summary: "Critical issue",
        },
        dependency: {
          manifest_path: "package.json",
        },
        html_url: "http://example.com/1",
      },
    ]);

    await run();

    expect(mockSetOutput).toHaveBeenCalledWith("ignored_alerts", 0);
    const summaryBody = (core.summary.addRaw as jest.Mock).mock
      .calls[0][0] as string;
    expect(summaryBody).not.toContain("### Ignored by");
  });
});

describe("parseIgnoreManifestPaths", () => {
  it("returns an empty array for an empty or absent value", () => {
    expect(parseIgnoreManifestPaths("")).toEqual([]);
    expect(parseIgnoreManifestPaths(undefined as unknown as string)).toEqual(
      [],
    );
  });

  it("splits on commas and newlines, trims whitespace and drops blank entries", () => {
    const raw = "\n .agents/**, , \n\n.claude/**\n,  \n .github/hooks/** ";
    expect(parseIgnoreManifestPaths(raw)).toEqual([
      ".agents/**",
      ".claude/**",
      ".github/hooks/**",
    ]);
  });
});

describe("isIgnoredManifestPath", () => {
  it("treats a leading slash as equivalent to no leading slash, anchored at the repository root", () => {
    expect(
      isIgnoredManifestPath(".agents/skills/x/package-lock.json", [
        ".agents/**",
      ]),
    ).toBe(true);
    expect(
      isIgnoredManifestPath(".agents/skills/x/package-lock.json", [
        "/.agents/**",
      ]),
    ).toBe(true);
    expect(isIgnoredManifestPath("src/.agents/x", [".agents/**"])).toBe(false);
    expect(isIgnoredManifestPath("src/.agents/x", ["/.agents/**"])).toBe(false);
  });

  it("`**` crosses directory separators while `*` matches only within one segment", () => {
    expect(isIgnoredManifestPath(".agents/a/b/file.json", [".agents/**"])).toBe(
      true,
    );
    expect(isIgnoredManifestPath(".agents/file.json", [".agents/*"])).toBe(
      true,
    );
    expect(isIgnoredManifestPath(".agents/a/b/file.json", [".agents/*"])).toBe(
      false,
    );
  });

  it("a trailing `/**` also matches the bare prefix path", () => {
    expect(isIgnoredManifestPath(".agents", [".agents/**"])).toBe(true);
  });

  it("matches a nested dot-directory under an already-ignored folder", () => {
    expect(isIgnoredManifestPath(".agents/.cache/x", [".agents/**"])).toBe(
      true,
    );
  });

  it("is case-sensitive", () => {
    expect(isIgnoredManifestPath(".agents/x", [".Agents/**"])).toBe(false);
    expect(isIgnoredManifestPath(".Agents/x", [".agents/**"])).toBe(false);
  });

  it("never matches, and never throws, for an empty or undefined manifest path", () => {
    expect(() =>
      isIgnoredManifestPath(undefined, [".agents/**"]),
    ).not.toThrow();
    expect(isIgnoredManifestPath(undefined, [".agents/**"])).toBe(false);
    expect(isIgnoredManifestPath("", [".agents/**"])).toBe(false);
  });
});
